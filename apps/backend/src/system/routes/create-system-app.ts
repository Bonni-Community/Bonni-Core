import { RuntimeStatusModule } from '../native/runtime-status.module.js';
import { RuntimeHealthModule } from '../native/runtime-health.module.js';
import { ClientDiagnosticsModule, LocalClientDiagnosticsModule } from '../native/client-diagnostics.module.js';
import { CoreNativeModule } from '../native/core-native.module.js';
import { ContactsModule } from '../native/contacts.module.js';
import { IdentitiesModule, LocalIdentitiesModule } from '../native/identities.module.js';
import { RealtimeModule } from '../native/realtime.module.js';
import { NfcManagementModule, LocalNfcManagementModule } from '../native/nfc.module.js';
import { PresenceManagementModule, LocalPresenceManagementModule, PresenceBridgeModule, presenceBridgeIngressGuard } from '../native/presence.module.js';
import { requireAuth } from '../../platform/security/identity/middleware/requireAuth.js';
import { requireAnyPermission, requirePermission } from '../../platform/security/identity/middleware/requirePermission.js';
import { assertCoreRuntimeBindings } from "../integrity/core-integrity-bootstrap.js";
import {boundedCustomerJson} from '../../core/customer-access/module-customer-access.js';
import { erasureStatusRouter } from "../../platform/auth/users/erasure-status.routes.js";
import http, { type HttpSurface, type NextFunction, type Request, type Response } from '@bonni/core-http';
import { registerClosedSystemFrontend } from "./system-frontend.js";

import {
  registerCoreRoutes,
  registerSnapshotBrandingReadRoutes,
} from "./registerCoreRoutes.js";
import { currentUserMiddleware } from "../../platform/auth/middleware/current-user.middleware.js";
import { getVerifiedRequestIdentity } from '../../platform/auth/request-identity/request-identity-context.js';
import { registerCoreAuth } from "../../platform/auth/registerCoreAuth.js";
import { registerModuleFrontends } from "../../platform/module-manager/frontend/module-frontend-runtime.js";
import { requestLogger } from "../../core/http/http.js";
import { notFound } from "../../core/http/http.js";
import { errorHandler } from "../../core/http/http.js";
import { localRouter } from "./local.routes.js";
import { createDatabaseContextMiddleware } from "../../core/database/database.js";
import { assertRunContainerMatchesDatabase } from "../runtime/run-container/index.js";
import { updateProbeGuard } from "../runtime/update-probe/index.js";
import { emergencyReadOnlyMethodGuard, isEmergencyRepairRequest } from "../../../scripts/runtime/emergency-read-only-guard.mjs";
import { runWithEmergencyAdministration } from '../../platform/auth/emergency-admin/emergency-auth-context.js';
import { browserCors, createBrowserOriginGuard } from "../../core/http/browser-origin.js";
import { boundedAuthJson, createAuthIpGuard, createAuthSubjectGuard } from "../../core/http/auth-ingress.js";

const DEFAULT_JSON_BODY_LIMIT = "50mb";
const MAX_JSON_BODY_BYTES = 50 * 1024 * 1024;
const MAX_TRUST_PROXY_HOPS = 8;

export function resolveExpressJsonLimit(value: string | undefined): string {
  const candidate = String(value ?? DEFAULT_JSON_BODY_LIMIT).trim().toLowerCase();
  const match = /^([1-9][0-9]{0,8})(b|kb|mb)?$/.exec(candidate);
  if (!match) throw new Error("EXPRESS_JSON_LIMIT_INVALID");
  const amount = Number(match[1]);
  const unit = match[2] ?? "b";
  const factor = unit === "mb" ? 1024 * 1024 : unit === "kb" ? 1024 : 1;
  if (!Number.isSafeInteger(amount) || amount * factor > MAX_JSON_BODY_BYTES) {
    throw new Error("EXPRESS_JSON_LIMIT_INVALID");
  }
  return `${amount}${unit}`;
}

export function resolveExpressTrustProxyHops(value: string | undefined): number {
  const candidate = String(value ?? "0").trim();
  if (!/^(?:0|[1-8])$/.test(candidate)) {
    throw new Error("EXPRESS_TRUST_PROXY_HOPS_INVALID");
  }
  const hops = Number(candidate);
  if (!Number.isSafeInteger(hops) || hops < 0 || hops > MAX_TRUST_PROXY_HOPS) {
    throw new Error("EXPRESS_TRUST_PROXY_HOPS_INVALID");
  }
  return hops;
}

function createBaseExpressApp(surface: "platform" | "local" = "platform"): HttpSurface {
  assertCoreRuntimeBindings();
  const app = http();
  const trustedProxyHops = resolveExpressTrustProxyHops(process.env.EXPRESS_TRUST_PROXY_HOPS);
  // Default 0 keeps caller-supplied forwarding headers untrusted. The closed
  // Runtime Compose explicitly enables exactly its one nginx hop.
  app.set("trust proxy", trustedProxyHops === 0 ? false : trustedProxyHops);

  // CSP frame-ancestors is the authoritative, modern framing policy. Sending
  // X-Frame-Options as well is ignored by browsers and creates a misleading
  // console warning for intentionally embedded opaque feature modules.
  const directUnraidWebUI = process.env.BONNI_DEPLOYMENT_MODE === "unraid-single-container";
  app.set("helmet", {
    frameguard: false,
    // Unraid's WebUI template serves HTTP directly. Its frontend assets must use the same origin.
    contentSecurityPolicy: {
      directives: { "upgrade-insecure-requests": directUnraidWebUI ? null : [] },
    },
  });
  // Only the standalone OCR worker needs WebAssembly. Keep the document policy intact.
  app.use((req,res,next)=>{
    if(req.path==="/capture-addon/dev41/capture/ocr/worker.min.js") {
      res.set("Content-Security-Policy","default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' blob:");
    }
    next();
  });
  app.use(requestLogger);
  app.use(createBrowserOriginGuard());
  app.use(browserCors);
  // Limit expensive public authentication work before parsing large bodies or
  // opening a database context. Aliases and local listeners share counters.
  app.use(createAuthIpGuard());
  app.use(boundedAuthJson);
  app.use(boundedCustomerJson);
  app.use(createAuthSubjectGuard());
  app.use("/api/privacy/erasure/status", http.json({ limit: "1kb", inflate: false }));
  app.use(http.json({ limit: resolveExpressJsonLimit(process.env.EXPRESS_JSON_LIMIT) }));
  app.use((req, res, next) => {
    res.locals.timecapsuleSurface = surface;
    (req as typeof req & { timecapsuleSurface?: "platform" | "local" }).timecapsuleSurface = surface;
    next();
  });
  app.use(createDatabaseContextMiddleware(surface));

  return app;
}


function registerNativeSurface(app: HttpSurface, modules: unknown[]) {
  // Capture the protections appropriate to this listener, before business routes.
  const ingress = http.Router();
  ingress.layers = [...app.layers];
  app.locals.nativeIngress = ingress;
  app.locals.nativeErrorHandler = errorHandler;
  app.locals.nativeModules = modules;
}

function registerIdentityManagementIngress(app: HttpSurface, localAliases = false) {
  const manager = requireAnyPermission('SYSTEM_ADMIN', 'auth.users.write');
  for (const prefix of localAliases ? ['/api/system/user/identities', '/api/system/users/identities'] : ['/api/system/user/identities']) {
    app.use(prefix, currentUserMiddleware, requireAuth, manager);
  }
  // system.routes -> control-api/system.routes -> systemUsersRouter had this
  // extra admin boundary on all three listeners. Never widen that alias.
  app.use('/api/system/system/user/identities', requireAuth, requirePermission('SYSTEM_ADMIN'), currentUserMiddleware, requireAuth, manager);
}


function registerNfcPresenceIngress(app: HttpSurface, localAliases = false) {
  const manager = requireAnyPermission('SYSTEM_ADMIN', 'auth.users.write');
  const admin = requirePermission('SYSTEM_ADMIN');
  const bases = ['/api/system/user', ...(localAliases ? ['/api/system/users'] : []), '/api/system/system/user'];
  // Compose only the existing authorization middleware, never business routes.
  const pipelines = [false, true].map(nested => [false, true].map(privileged => {
    const pipeline = http.Router({ mergeParams: true });
    pipeline.use(...(nested ? [requireAuth, admin] : []), currentUserMiddleware, requireAuth, manager, ...(privileged ? [admin] : []));
    return pipeline;
  }));
  app.use((req, res, next) => {
    const declared = typeof req.route?.path === 'string' ? req.route.path : '';
    // Fastify decodes static segments. Authorize its matched native declaration
    // so encoded prefixes/leaves cannot evade a raw-path permission check.
    // Unknown paths still use the old raw-prefix/fallthrough behavior.
    const native = /^\/api\/system\/(?:user|users|system\/user)\/(?:members\/:memberId\/nfc(?:\/:tagId\/revoke)?|presence(?:\/(?:settings|bridges(?:\/:id\/revoke)?))?)\/?$/iu.test(declared);
    const path = native ? declared : req.path;
    const base = bases.find(candidate => path.toLowerCase().startsWith(candidate + '/'));
    if (!base) return next();
    const tail = path.slice(base.length);
    const presence = /^\/presence(?:\/|$)/iu.test(tail);
    if (!presence && !/^\/members\/[^/]+\/nfc(?:\/|$)/iu.test(tail)) return next();
    const method = req.method.toUpperCase();
    const leaf = tail.slice('/presence'.length).replace(/\/+$/u, '') || '/';
    const privileged = presence && ((method === 'POST' && /^\/(?:settings|bridges(?:\/[^/]+\/revoke)?)$/iu.test(leaf))
      || (['GET', 'HEAD'].includes(method) && /^\/bridges$/iu.test(leaf)));
    return pipelines[base === '/api/system/system/user' ? 1 : 0]![privileged ? 1 : 0]!(req, res, next);
  });
}

function registerErrorHandling(app: HttpSurface) {
  app.use(notFound);
  app.use(errorHandler);
}

export async function createPlatformApp(): Promise<HttpSurface> {
  assertCoreRuntimeBindings();
  // Bonni-Core Base must be able to start after a clean database reset even
  // when runcontainer/runtime identity rows have not been synchronised yet.
  // The mismatch is visible in runtime/health APIs, but it must not prevent
  // the active platform backend from listening on PORT.
  await assertRunContainerMatchesDatabase().catch((error) => {
    console.warn("[bonni-core] RunContainer/database identity check skipped for platform start", {
      code: error?.code || error?.message || error?.name || "RUNCONTAINER_CHECK_FAILED",
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  });

  const app = createBaseExpressApp("platform");

  // Candidate containers must not become an unnoticed second writer merely
  // because all normal application routers can be loaded successfully.
  app.use(updateProbeGuard);

  app.use("/api/privacy/erasure", erasureStatusRouter);
  registerCoreAuth(app);
  // Keep the full existing contact authentication (including vault/session
  // checks) in the shared ingress, before native pipes or domain methods.
  app.use('/api/contacts', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); return requireAuth(req, res, next);
  });
  // Keep the entire former nested user-router chain before native validation.
  registerIdentityManagementIngress(app);
  registerNfcPresenceIngress(app);
  app.use('/api/bridge/presence', presenceBridgeIngressGuard);
  registerNativeSurface(app, [CoreNativeModule, RuntimeHealthModule, RuntimeStatusModule, ClientDiagnosticsModule, ContactsModule, IdentitiesModule, NfcManagementModule, PresenceManagementModule, PresenceBridgeModule, RealtimeModule]);
  registerCoreRoutes(app);

  const { registerModules } = await import(
    "../../platform/module-manager/loader/index.js"
  );

  const { provisionBundledMessenger } = await import(
    "../../platform/module-manager/install/bundled-messenger.js"
  );
  await provisionBundledMessenger().catch(error => {
    console.warn("[bonni-core] Messenger-Ersteinrichtung konnte nicht abgeschlossen werden", {
      code: error instanceof Error ? error.message : "BUNDLED_MESSENGER_SETUP_FAILED",
    });
  });

  await registerModules(app);
  await registerModuleFrontends(app);

  registerClosedSystemFrontend(app);

  registerErrorHandling(app);

  return app;
}


export async function createRedundantSystemApp(options: {
  registerBranding?: (app: HttpSurface) => void;
} = {}): Promise<HttpSurface> {
  const app = createBaseExpressApp("local");

  // Notlauf-Backend: eigener Prozess, eigener Port, JSON-Runtime.
  // Es lädt bewusst keine Fachmodul-Router hart nach, damit das Rettungssystem
  // auch dann startet, wenn active oder die Datenbank nicht verfügbar ist.
  // The old Emergency image may coexist with a newer Active for 14 days. This
  // application gate is one layer of the writer lease: direct localhost ports
  // can never turn Emergency into a second productive database writer.
  app.use((_req, _res, next) => runWithEmergencyAdministration(next));
  app.use(emergencyReadOnlyMethodGuard);
  (options.registerBranding || registerSnapshotBrandingReadRoutes)(app);
  app.use(currentUserMiddleware);
  app.use(async (req, res, next) => {
    if (!isEmergencyRepairRequest(req)) return next();
    res.setHeader('Cache-Control', 'no-store');
    const granted = { authentication: false, permission: false };
    await requireAuth(req, res, () => { granted.authentication = true; });
    if (!granted.authentication) return;
    await requirePermission('SYSTEM_ADMIN')(req, res, () => { granted.permission = true; });
    if (!granted.permission) return;
    const identity = getVerifiedRequestIdentity();
    if (!identity || !['ADMIN', 'MEMBER'].includes(identity.type)) {
      res.status(403).json({ error: 'EMERGENCY_ADMIN_REQUIRED' }); return;
    }
    next();
  });
  registerIdentityManagementIngress(app, true);
  registerNfcPresenceIngress(app, true);
  registerNativeSurface(app, [RuntimeHealthModule, RuntimeStatusModule, LocalClientDiagnosticsModule, LocalIdentitiesModule, LocalNfcManagementModule, LocalPresenceManagementModule]);
  app.use("/api", localRouter);

  registerClosedSystemFrontend(app);
  registerErrorHandling(app);

  return app;
}

export async function createLocalSystemApp(options: {
  registerBranding?: (app: HttpSurface) => void;
} = {}): Promise<HttpSurface> {
  const app = createBaseExpressApp("local");

  // Local/Sandbox/Notlauf must not depend on OIDC. The local listener exposes
  // only core runtime and System routes, not application modules.
  (options.registerBranding || registerSnapshotBrandingReadRoutes)(app);
  app.use(currentUserMiddleware);
  registerIdentityManagementIngress(app, true);
  registerNfcPresenceIngress(app, true);
  registerNativeSurface(app, [RuntimeHealthModule, RuntimeStatusModule, LocalClientDiagnosticsModule, LocalIdentitiesModule, LocalNfcManagementModule, LocalPresenceManagementModule]);
  app.use("/api", localRouter);

  registerErrorHandling(app);

  return app;
}
