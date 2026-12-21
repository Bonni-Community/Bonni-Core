// Stage the container adapter in a freshly extracted, validated build tree.
// The scripts live under the existing integrity policy and are signed along
// with the rest of the exact inventory. Never modify a user's installation.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, lstat, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

if (process.argv.length !== 3) throw Error('Usage: node prepare-context.mjs <extracted-source>');
const root = resolve(process.argv[2]);
const core = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
if (core.name !== '@bonni/core-x' || !/^\d+\.\d+\.\d+(?:-x-DEV[1-9]\d*)?$/u.test(core.version)) {
  throw Error('UNEXPECTED_CORE_X_SOURCE');
}
const pin = await readFile(join(root, 'apps/backend/src/system/integrity/core-integrity-trust.ts'));
if (createHash('sha256').update(pin).digest('hex') !== '2360ac0fa81d449ac77904a10e00a729de2aa5ad80198b51e130ca0eb3e7dc60') {
  throw Error('CORE_TRUST_CHANGED');
}
for (const part of ['.', 'apps', 'apps/backend', 'apps/backend/scripts', 'apps/backend/scripts/deployment']) {
  if (!(await lstat(join(root, part))).isDirectory()) throw Error('INVALID_CONTAINER_CONTEXT');
}
const modules = join(root, 'modules');
await mkdir(modules, { recursive: true });
if (!(await lstat(modules)).isDirectory()) throw Error('INVALID_MODULE_INPUTS');
// This version assembles into the package tree itself. It cannot safely
// consume the read-only, detached module sources supported by DEV64.
if (core.version === '0.1.23' && (await readdir(modules)).length) {
  throw Error('CORE_0_1_23_REQUIRES_STANDALONE_BUILD');
}
const target = join(root, 'apps/backend/scripts/deployment/core-x-container');
const existing = await lstat(target).catch(error => {
  if (error.code === 'ENOENT') return null;
  throw error;
});
if (existing && (!existing.isDirectory() || core.version !== '0.1.23')) {
  throw Error('UNEXPECTED_CONTAINER_ADAPTER');
}
if (!existing) await mkdir(target);
for (const script of ['entrypoint.mjs', 'health.mjs']) {
  // Keep the 0.1.23 container's own app maintenance entry, when present.
  if (existing) {
    if (!(await lstat(join(target, script))).isFile()) throw Error('INVALID_CONTAINER_ADAPTER');
    continue;
  }
  await writeFile(join(target, script), await readFile(new URL(script, import.meta.url)), {
    flag: 'wx', mode: 0o644,
  });
}
