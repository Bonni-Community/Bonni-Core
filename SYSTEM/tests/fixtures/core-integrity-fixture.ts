import type { TestContext } from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  CORE_INTEGRITY_FILE,
  CORE_INTEGRITY_ROOTS,
  CORE_INTEGRITY_FIXED_FILES,
  buildCoreIntegrityPayload,
  signCoreIntegrity,
} from '../../apps/backend/src/system/integrity/core-integrity.ts';

export const FIXTURE_CORE_VERSION = '0.1.22-x-DEV44';
export const FIXTURE_DEPENDENCY_FILE = 'node_modules/runtime-library/index.js';
export const FIXTURE_PRISMA_FILE = 'node_modules/.prisma/client/index.js';
export const FIXTURE_CORE_FILE = 'apps/backend/dist/fixture-runtime.js';
export const FIXTURE_FRONTEND_FILE = 'apps/backend/public/system/assets/app.js';

/** A deliberately small complete runtime profile. All keys are disposable and generated only in memory. */
export async function createIntegrityFixture(t: Pick<TestContext, 'after'>) {
  const root = await mkdtemp(join(tmpdir(), 'bonni-core-integrity-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keyId = 'synthetic-core-release';
  const trustedKeys: Record<string, string> = { [keyId]: publicKey.export({ type: 'spki', format: 'pem' }).toString() };
  const write = async (relative: string, value: string) => {
    const file = join(root, relative);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, value, { mode: 0o644 });
  };
  for (const directory of CORE_INTEGRITY_ROOTS) {
    await write(directory + '/fixture-runtime.js', 'export const original = "AAAA";\n');
  }
  await write('deploy/core-x/update/compose.yaml', '{"fixture":"managed profile"}\n');
  for (const relative of CORE_INTEGRITY_FIXED_FILES) {
    const name = relative === 'package.json' ? '@bonni/core-x'
      : relative === 'apps/api/package.json' ? '@bonni/core-api-x'
      : relative === 'apps/backend/package.json' ? '@bonni/core-backend-x'
      : relative === 'apps/frontend/package.json' ? '@bonni/core-frontend-x'
      : relative === 'packages/http/package.json' ? '@bonni/core-http'
      : '@bonni/core-contracts';
    const value = relative === 'apps/APP-INSTALL-TRUST.json'
      ? { schema: 'bonni.app-install-trust/v1', keys: [{ keyId, scopes: ['RELEASE'], publicKey: trustedKeys[keyId] }] }
      : relative === 'apps/MODULE-EXECUTION-POLICY.json'
        ? { schemaVersion: 'bonni.module-execution-policy/v1', firstPartySignerBindings: [], approvedBundlePins: [] }
      : relative === 'package-lock.json'
        ? { name: '@bonni/core-x', version: FIXTURE_CORE_VERSION, lockfileVersion: 3, packages: {} }
        : { name, version: FIXTURE_CORE_VERSION, private: true, type: 'module' };
    await write(relative, JSON.stringify(value) + '\n');
  }
  await write(FIXTURE_DEPENDENCY_FILE, 'export const dependency = "AAAA";\n');
  await write(FIXTURE_PRISMA_FILE, 'export const generated = "AAAA";\n');
  await write(FIXTURE_FRONTEND_FILE, 'window.fixture = "AAAA";\n');
  await write('apps/backend/public/system/index.html', '<!doctype html><script src="assets/app.js"></script>\n');
  const writeJson = async (value: unknown) => write(CORE_INTEGRITY_FILE, JSON.stringify(value) + '\n');
  const seal = async () => {
    const payload = buildCoreIntegrityPayload(root);
    const signed = signCoreIntegrity(payload, keyId, privateKey);
    await writeJson(signed);
    return { payload, signed };
  };
  const { payload, signed } = await seal();
  return { root, privateKey, publicKey, keyId, trustedKeys, payload, signed, seal, write, writeJson };
}
