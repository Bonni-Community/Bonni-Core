/** Local readiness report only. Never contacts a share or takes credentials. */
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { smbClientTransport } from '../apps/backend/dist/system/routes/explorer/smb/smb-client.js';
import { createModulePrivateDataRuntime } from '../apps/backend/dist/platform/security/crypto/module-private-data-runtime.js';

if (process.argv.length !== 2) throw new Error('Usage: node tools/smb-nas-preflight.ts');
let clientExecutable = false;
try {
  await access('/usr/bin/smbclient', constants.X_OK);
  const info = await stat('/usr/bin/smbclient');
  clientExecutable = info.isFile() && (info.mode & 0o6022) === 0;
} catch { /* Missing client is a reported prerequisite, not a connection. */ }
let privateDataConfigured = false;
try {
  const port = createModulePrivateDataRuntime('core.smb-connections');
  const sealed = port.encrypt('preflight', 'readiness', 'local-readiness');
  privateDataConfigured = port.decrypt('preflight', 'readiness', sealed) === 'local-readiness';
} catch { /* Never print the key, ciphertext or runtime error details. */ }
const health = await smbClientTransport.health();
const result = {
  schemaVersion: 'bonni.smb-nas-preflight/v1',
  scope: 'Local readiness only; no SMB target, authentication or share operation was tested.',
  platform: process.platform,
  nodeMajor: Number(process.versions.node.split('.')[0]),
  clientExecutable,
  privateDataConfigured,
  trustedNasOptIn: process.env.BONNI_SMB_TRUST_SERVER_REFERRALS === 'true',
  client: health,
};
console.log(JSON.stringify(result, null, 2));
if (process.platform !== 'linux' || result.nodeMajor < 24 || !clientExecutable || !privateDataConfigured || !health.available) process.exitCode = 1;
