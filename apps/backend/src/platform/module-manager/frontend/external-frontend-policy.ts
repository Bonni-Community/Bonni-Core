import type { Response } from '@bonni/core-http';
import { externalAddonDeclarationSchema, moduleApiNamespace } from '../external-runtime/contracts.js';
import { getModuleFrontendState, moduleFrontendStateMatches } from '../external-runtime/frontend-state.js';
import { isModulePackageRelativePath } from '../module-entry-containment.js';
import { validateModuleRpcContract } from '../manifests/module-rpc-contract.js';
import type { ModuleManifestFrontend, ModuleManifestSummary, ModuleRpcBodyPolicy, ModuleRpcContract } from '../types.js';

export type ExternalFrontendPolicy = Readonly<{ mountPath: string; publicRoot: string; entryPath: string; rpcContract: ModuleRpcContract }>;
const fail = (): never => { throw Object.assign(new Error('MODULE_EXTERNAL_FRONTEND_POLICY_INVALID'), { code: 'MODULE_EXTERNAL_FRONTEND_POLICY_INVALID' }); };
const frontendKeys = new Set(['entry', 'runtimeEntry', 'integration', 'transport', 'rpcContract', 'rpcContractPath', 'publicRoot', 'mountPath', 'route', 'localProcessing', 'sandboxCapabilities']);
/** Additional validation of the signed declaration. It cannot grant an alias,
 * a legacy token transport, a foreign API route or privileged UI capabilities. */
export function assertExternalFrontendPolicy(manifest: ModuleManifestSummary): ExternalFrontendPolicy | null {
  const frontend = manifest.frontend;
  if (!frontend) return null;
  const base = moduleApiNamespace(manifest.key), [kind, slug] = manifest.key.split('.');
  const mountPath = `/feature-modules/${kind}-${slug}`, entryPath = `${mountPath}/index.html`;
  if (frontend.integration !== 'iframe' || frontend.transport !== 'opaque-rpc-v1'
    || Object.keys(frontend).some(key => !frontendKeys.has(key))
    || frontend.localProcessing === true || (frontend.sandboxCapabilities?.length ?? 0) > 0
    || manifest.metadata?.extensionTarget !== undefined
    || frontend.mountPath !== undefined && frontend.mountPath !== mountPath
    || frontend.entry !== undefined && !isModulePackageRelativePath(frontend.entry)
    || frontend.runtimeEntry !== undefined && ![mountPath, mountPath + '/', entryPath, entryPath + '?v=' + encodeURIComponent(manifest.version)].includes(frontend.runtimeEntry)) fail();
  const publicRoot = frontend.publicRoot ?? 'frontend/dist';
  if (!isModulePackageRelativePath(publicRoot)) fail();
  const declaration = externalAddonDeclarationSchema.parse(manifest.metadata?.externalRuntime);
  const rpc = validateModuleRpcContract(frontend.rpcContract, manifest.key);
  if (rpc.basePath !== base) fail();
  for (const route of rpc.routes) {
    const fullPath = route.path.startsWith('/api/') ? route.path : base + (route.path.startsWith('/') ? route.path : '/' + route.path);
    const backend = declaration.routes.find(candidate => (candidate.method === route.method || route.method === 'HEAD' && candidate.method === 'GET')
      && base + (candidate.path === '/' ? '' : candidate.path.replace(/:([a-zA-Z][a-zA-Z0-9_]*)/g, '{$1}')) === fullPath.replace(/\/$/, ''));
    if (!backend) return fail();
    if ((route.headers?.length ?? 0) > 0 || (route.responseType ?? 'json') !== backend.response) fail();
    const body: ModuleRpcBodyPolicy | undefined = typeof route.body === 'string' ? { type: route.body } : route.body;
    const bodyType = body?.type ?? (['GET', 'HEAD'].includes(route.method) ? 'none' : 'json');
    if (backend.body === 'text' ? bodyType !== 'blob' || body?.contentType !== 'text/plain' : bodyType !== backend.body) fail();
    if (bodyType !== 'none' && (body?.maxBytes ?? rpc.maxBodyBytes ?? 256 * 1024) > backend.maxRequestBytes) fail();
  }
  return Object.freeze({ mountPath, publicRoot, entryPath, rpcContract: rpc });
}
/** Metadata APIs use the same publication gate as the static server. Returning
 * an unverified runtimeEntry would let a legacy iframe receive Core tokens. */
export function getAuthorizedModuleFrontend(manifest: ModuleManifestSummary): ModuleManifestFrontend | null {
  const state = getModuleFrontendState(manifest.key);
  if (!moduleFrontendStateMatches(state, manifest) || !manifest.frontend) return null;
  if (state.execution === 'first-party') return manifest.frontend;
  try {
    const policy = assertExternalFrontendPolicy(manifest);
    if (!policy) return null;
    return { ...manifest.frontend, integration: 'iframe', transport: 'opaque-rpc-v1', mountPath: policy.mountPath,
      runtimeEntry: policy.entryPath, rpcContract: policy.rpcContract };
  } catch { return null; }
}
export const EXTERNAL_FRONTEND_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'",
  "connect-src 'none'", "worker-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  "frame-src 'none'", "frame-ancestors 'self'", 'sandbox allow-scripts',
].join('; ');
/** Response CSP also isolates direct top-level navigation, independently of
 * iframe attributes chosen by a client. No allow-same-origin is ever granted. */
export function setExternalFrontendResourceHeaders(response: Response): void {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy', EXTERNAL_FRONTEND_CSP);
  response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Content-Type-Options', 'nosniff');
}
