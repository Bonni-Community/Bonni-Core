import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(root, 'migration/typescript/SYSTEM/backend/src');
const targetRoot = join(root, 'apps/backend/src');
const files: Array<{ source: string; target: string; changed: boolean }> = [];
for (const entry of await readdir(sourceRoot, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const source = relative(sourceRoot, join(entry.parentPath, entry.name)).replaceAll('\\', '/');
  const target = source.replace('core/http/express-runtime.ts', 'core/http/http-runtime.ts').replace('core/types/express.d.ts', 'core/types/http.d.ts');
  const [before, after] = await Promise.all([readFile(join(sourceRoot, source)), readFile(join(targetRoot, target))]);
  assert.doesNotMatch(after.toString(), /(?:from\s*|import\s*\(|require\s*\()['"](?:express|@nestjs\/platform-express|cors)['"]/, target);
  files.push({ source, target, changed: !before.equals(after) });
}
const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
for (const dependency of ['express', '@nestjs/platform-express', 'cors']) assert.ok(!lock.packages['node_modules/' + dependency], dependency);
const release = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
assert.match(release, /^0\.1\.\d+(?:-x-DEV\.?\d+)?$/);
for (const workspace of ['apps/api', 'apps/backend', 'apps/frontend', 'packages/contracts', 'packages/http']) {
  const metadata = JSON.parse(await readFile(join(root, workspace, 'package.json'), 'utf8'));
  assert.equal(metadata.version, release, workspace);
}
const result = { release: 'Bonni-Core-' + release, originalBackendSourceFiles: files.length,
  mappedSourceFiles: files.length, changedSourceFiles: files.filter(file => file.changed).length,
  expressRuntimeInstalled: false, standardStueberlAppCompatibilityRequired: false,
  sourceMappingSha256: createHash('sha256').update(JSON.stringify(files)).digest('hex'), files };
await writeFile(join(root, 'docs/verification/porting-manifest.json'), JSON.stringify(result, null, 2) + '\n');
console.info(JSON.stringify({ release: result.release, mappedSourceFiles: files.length, changedSourceFiles: result.changedSourceFiles, expressRuntimeInstalled: false }));
const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0'));
// DEV43 intentionally retires the generic member page. The immutable origin stays in migration/typescript.
const retiredFrontendResources = new Set(['src/system/auth/MemberArea.jsx', 'src/system/auth/MemberArea.css']);
let runtimeResources = 0;
for (const [source, target] of [['migration/typescript/SYSTEM/backend', 'apps/backend'], ['migration/typescript/SYSTEM/frontend', 'apps/frontend']] as const) {
  for (const entry of await readdir(join(root, source), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const name = relative(join(root, source), join(entry.parentPath, entry.name)).replaceAll('\\', '/');
    if (name === 'package-lock.json' || name.startsWith('dist/') || name.startsWith('public/system/') || name.startsWith('prisma/domains/assembled/')) continue;
    const candidate = (target + '/' + name).replace('src/core/http/express-runtime.ts', 'src/core/http/http-runtime.ts').replace('src/core/types/express.d.ts', 'src/core/types/http.d.ts');
    if (source.endsWith('/frontend') && retiredFrontendResources.has(name)) {
      await assert.rejects(readFile(join(root, candidate)), { code: 'ENOENT' });
      continue;
    }
    await readFile(join(root, candidate));
    assert.ok(tracked.has(candidate), 'Required resource missing from Git delivery: ' + candidate);
    runtimeResources++;
  }
}
console.info(JSON.stringify({ requiredOriginalRuntimeResources: runtimeResources, deliveryTracked: true }));
