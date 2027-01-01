import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baseline = JSON.parse(await readFile(join(root, 'docs/baseline.json'), 'utf8')) as {
  commit: string; files: Array<{path: string; sha256: string; size: number}>;
};
// main darf weiterentwickelt werden. Die ursprüngliche Herkunft bleibt erhalten;
// neue main-Commits werden separat über sync:check abgeglichen.
execFileSync('git', ['merge-base', '--is-ancestor', baseline.commit, 'main'], { cwd: root });
const reference = join(root, 'migration/typescript');
for (const file of baseline.files) {
  const bytes = await readFile(join(reference, file.path));
  assert.equal(bytes.length, file.size, file.path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256, file.path);
}
const actual = await readdir(reference, { recursive: true, withFileTypes: true });
const paths = actual.filter((entry) => entry.isFile()).map((entry) =>
  relative(reference, join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
assert.deepEqual(paths, baseline.files.map((file) => file.path).sort());

// Die neue API muss unabhängig von Express und vom Referenzbackend bleiben.
for (const directory of ['apps/api/src', 'apps/backend/src', 'packages/http/src', 'packages/contracts/src']) {
  for (const entry of await readdir(join(root, directory), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    const path = join(entry.parentPath, entry.name);
    const source = await readFile(path, 'utf8');
    assert.doesNotMatch(source, /(?:from\s*|import\s*\()['"](?:express|@nestjs\/platform-express|[^'"]*migration\/)/, path);
  }
}
const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
assert.ok(!lock.packages['node_modules/express']);
assert.ok(!lock.packages['node_modules/@nestjs/platform-express']);
console.info(JSON.stringify({ branch: 'x', baselineCommit: baseline.commit, referenceFiles: paths.length,
  referenceMatches: true, legacyRuntimeImports: false, expressInstalled: false }, null, 2));
