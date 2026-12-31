import { recordNativeCapturePresence } from '../../../scripts/backup/native-capture-operation-gate.mjs';
import { captureSocketPath, readCapturePrivateToken, startCaptureCoreCallback, assertCapturePrivateDirectory } from './capture-callback-server.js';
import { createCaptureProcessingAuthority } from './processing-authority-runtime.js';
import { getServerPrismaClient, getDatabaseRoutingStatus } from '../database/database.js';
import { reloadVerifiedRequestSession } from '../../platform/auth/middleware/current-user.middleware.js';
import { runWithVerifiedRequestIdentity } from '../../platform/auth/request-identity/request-identity-context.js';
import { assertAccountNotErasing } from '../../platform/auth/users/erasure-write-barrier.js';
import { readPublicWebPage } from '../http/public-web.js';
import type { ModuleServicesPort } from './module-services-runtime.js';
import path from 'node:path';

const denied = (code: string) => Object.assign(new Error(code), { code, statusCode: 503 });
import { createProcessingAuthorityStore, assertCaptureNativeRouteSupported } from './capture-native-bridge-policy.js';
export { isCaptureNativeBridge } from './capture-native-bridge-policy.js';
export async function createStagedCaptureNativeAuthority(moduleServices: ModuleServicesPort) {
  recordNativeCapturePresence();
  assertCaptureNativeRouteSupported(getDatabaseRoutingStatus());
  const hostSocket = captureSocketPath(process.env.BONNI_CAPTURE_HOST_SOCKET);
  const callbackSocket = captureSocketPath(process.env.BONNI_CAPTURE_CORE_CALLBACK_SOCKET);
  if (hostSocket === callbackSocket) throw denied('CAPTURE_DISTINCT_SOCKETS_REQUIRED');
  await assertCapturePrivateDirectory(path.dirname(hostSocket));
  const [hostToken, callbackToken] = await Promise.all([
    readCapturePrivateToken(process.env.BONNI_CAPTURE_HOST_TOKEN_FILE || ''),
    readCapturePrivateToken(process.env.BONNI_CAPTURE_CORE_CALLBACK_TOKEN_FILE || ''),
  ]);
  if (hostToken === callbackToken) throw denied('CAPTURE_DISTINCT_TOKENS_REQUIRED');
  const database = getServerPrismaClient('core');
  const authority = createCaptureProcessingAuthority({ socketPath: hostSocket, token: hostToken }, {
    store: createProcessingAuthorityStore(database),
    async assertAvailable() { assertCaptureNativeRouteSupported(getDatabaseRoutingStatus()); },
    async reloadSession(session) { const actor = await reloadVerifiedRequestSession(session); await assertAccountNotErasing(actor.accountId); return actor; },
    async readInstance() {
      const rows = await database.systemSetting.findMany({ where: { key: { in: ['system.instance.organizationId', 'system.instance.tenantId'] } } });
      const values = new Map(rows.map(row => [row.key, row.value]));
      // Missing/corrupt values deny. No random/bootstrap or in-process cache.
      return { organizationId: values.get('system.instance.organizationId') as string, tenantId: values.get('system.instance.tenantId') as string };
    },
    readPublicWeb: readPublicWebPage,
    async invokeModuleService(actor, session, target) {
      return runWithVerifiedRequestIdentity(actor, () => moduleServices.invoke(target.provider, target.id, target.version, target.operation, target.input), session);
    },
  });
  const callback = await startCaptureCoreCallback(callbackSocket, callbackToken, authority);
  return Object.freeze({ runtime: authority.runtime, activate() { assertCaptureNativeRouteSupported(getDatabaseRoutingStatus()); authority.activate(); },
    dispose() { authority.dispose(); },
    close: callback.close,
  });
}
