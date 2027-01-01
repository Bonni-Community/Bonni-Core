import { Router, json as parseJson, text as parseText, type Request, type RequestHandler } from '@bonni/core-http';
import { currentUserMiddleware } from '../../auth/middleware/current-user.middleware.js';
import { requireAuth } from '../../security/identity/middleware/requireAuth.js';
import { getVerifiedRequestIdentity, getVerifiedRequestSessionAssurance, type RequestIdentity } from '../../auth/request-identity/request-identity-context.js';
import { assertAccountNotErasing } from '../../auth/users/erasure-write-barrier.js';
import { boundedJson, externalAddonDeclarationSchema, externalAddonError, externalAddonRequestSchema,
  moduleApiNamespace, type ExternalAddonDeclaration, type ExternalAddonRequest, type ExternalAddonRoute } from './contracts.js';
import type { ExternalAddonHost } from './host.js';

type ResolvedAuth = { accountId?: unknown; roles?: unknown; permissions?: unknown };
/** Full Core auth supplies resolved rights. Profiles select existing rights. */
export function externalAddonAccessAllowed(identity: RequestIdentity | null, auth: ResolvedAuth | undefined, moduleKey: string, profile?: string): boolean {
  if (!identity || auth?.accountId !== identity.accountId || !Array.isArray(auth.roles) || !Array.isArray(auth.permissions)) return false;
  const permissions = identity.type === 'TERMINAL' ? [...identity.permissions] : auth.permissions.filter((value): value is string => typeof value === 'string');
  const roles = identity.type === 'TERMINAL' ? [] : auth.roles.filter((value): value is string => typeof value === 'string');
  const normalize = (value: string) => value.trim().toUpperCase().replaceAll('.', '_');
  const admin = permissions.some(value => value === '*' || normalize(value) === 'SYSTEM_ADMIN')
    || roles.some(value => ['ADMIN', 'SYSTEM_ADMIN'].includes(normalize(value)));
  return admin || Boolean(profile && permissions.includes(`module.${moduleKey.replace('.', '-')}.${profile}`));
}
function safeRequest(req: Request, route: ExternalAddonRoute): ExternalAddonRequest {
  const contentType = String(req.get('content-type') || '').split(';', 1)[0]!.trim().toLowerCase();
  let body: unknown;
  if (route.body === 'none') {
    if (req.body !== undefined && req.body !== null && !(typeof req.body === 'string' && !req.body)) throw externalAddonError('EXTERNAL_ADDON_BODY_FORBIDDEN', 400);
  } else {
    const expected = route.body === 'json' ? 'application/json' : 'text/plain';
    if (contentType !== expected || route.body === 'text' && typeof req.body !== 'string') throw externalAddonError('EXTERNAL_ADDON_CONTENT_TYPE_INVALID', 415);
    body = boundedJson(req.body, route.maxRequestBytes);
  }
  // Fastify's query parser uses its own safe prototype. Copy its data entries
  // into plain transport records before the strict JSON boundary.
  return externalAddonRequestSchema.parse(boundedJson({ kind: 'http', method: req.method.toUpperCase(), path: req.path,
    params: Object.fromEntries(Object.entries(req.params)), query: Object.fromEntries(Object.entries(req.query)),
    ...(route.body === 'none' ? {} : { body, contentType }) }, route.maxRequestBytes));
}
export type ExternalAddonProxyOptions = {
  moduleKey: string; declaration: ExternalAddonDeclaration; host: ExternalAddonHost;
  allowedProfiles?: readonly string[]; grantedCapabilities?: readonly string[];
};
/** Static Core routes serialize no raw request, header, cookie or identity. */
export function createExternalAddonProxy(options: ExternalAddonProxyOptions): Router {
  const declaration = externalAddonDeclarationSchema.parse(options.declaration);
  const base = moduleApiNamespace(options.moduleKey), profiles = new Set(options.allowedProfiles ?? []);
  if ([...profiles].some(profile => !/^[a-z][a-z0-9-]{0,63}$/.test(profile))
    || declaration.routes.some(route => route.profile && !profiles.has(route.profile))) throw externalAddonError('EXTERNAL_ADDON_PROFILE_UNDECLARED');
  const grants = new Set(options.grantedCapabilities ?? []);
  if (declaration.capabilities.some(capability => !grants.has(capability))) throw externalAddonError('EXTERNAL_ADDON_CAPABILITY_UNAVAILABLE');
  const router = Router();
  for (const route of declaration.routes) {
    const authorize: RequestHandler = (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      const identity = getVerifiedRequestIdentity(), session = getVerifiedRequestSessionAssurance();
      if (!identity || !session || session.accountId !== identity.accountId || session.credentialRevision !== identity.credentialRevision) return res.status(401).json({ error: 'INVALID_OR_ENDED_SESSION' });
      if (!externalAddonAccessAllowed(identity, req.auth as ResolvedAuth | undefined, options.moduleKey, route.profile)) return res.status(403).json({ error: 'FORBIDDEN' });
      return next();
    };
    const handle: RequestHandler = async (req, res) => {
      const controller = new AbortController(), aborted = () => controller.abort();
      req.once('aborted', aborted); res.once('close', aborted);
      try {
        const identity = getVerifiedRequestIdentity();
        if (!identity) throw externalAddonError('EXTERNAL_ADDON_AUTHENTICATION_REQUIRED', 401);
        await assertAccountNotErasing(identity.accountId);
        if (controller.signal.aborted) throw externalAddonError('EXTERNAL_ADDON_CALL_REVOKED');
        let input: ExternalAddonRequest;
        try { input = safeRequest(req, route); }
        catch (error) {
          if (typeof (error as { code?: unknown })?.code === 'string') throw error;
          throw externalAddonError('EXTERNAL_ADDON_REQUEST_INVALID', 400);
        }
        const output = await options.host.invoke(input, { signal: controller.signal });
        if (output.kind !== 'http' || output.contentType !== (route.response === 'json' ? 'application/json' : 'text/plain')) throw externalAddonError('EXTERNAL_ADDON_RESPONSE_INVALID');
        boundedJson(output.body, route.maxResponseBytes);
        if (controller.signal.aborted || res.writableEnded || res.destroyed) return;
        res.status(output.status).setHeader('Cache-Control', 'no-store');
        if ([204, 304].includes(output.status) || req.method.toUpperCase() === 'HEAD') return res.end();
        if (route.response === 'json') return res.json(output.body);
        return res.type('text/plain; charset=utf-8').send(output.body);
      } catch (error) {
        if (res.writableEnded || res.destroyed) return;
        const proposed = error as { code?: unknown; statusCode?: unknown };
        const code = typeof proposed.code === 'string' && /^EXTERNAL_ADDON_[A-Z0-9_]+$/.test(proposed.code) ? proposed.code : 'EXTERNAL_ADDON_UNAVAILABLE';
        const status = typeof proposed.statusCode === 'number' && proposed.statusCode >= 400 && proposed.statusCode <= 599 ? proposed.statusCode : 503;
        return res.status(status).json({ error: code });
      } finally { req.off('aborted', aborted); res.off('close', aborted); }
    };
    const path = base + (route.path === '/' ? '' : route.path);
    const parsers = route.body === 'none' ? [] : [route.body === 'json' ? parseJson({ limit: route.maxRequestBytes }) : parseText({ limit: route.maxRequestBytes, type: 'text/plain' })];
    router[route.method.toLowerCase() as 'get' | 'head' | 'post' | 'put' | 'patch' | 'delete'](path, currentUserMiddleware, requireAuth, authorize, ...parsers, handle);
  }
  return router;
}
