import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { CORE_X_VERSION } from '../packages/contracts/dist/index.js';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(root, 'migration/typescript/SYSTEM/backend/src');
const targetRoot = join(root, 'apps/backend/src');
const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0'));
// Only reviewed native retirements are permitted. A missing arbitrary file is
// still a failed delivery check, never an implicit completed migration.
const retiredBackendAdapters = {
  'platform/security/nfc/routes.ts': {
    target: 'system/native/nfc.module.ts',
    contracts: ['packages/contracts/src/nfc.ts'],
    parityTests: ['tests/native-nfc.test.ts', 'tests/nfc-presence-sdk.test.ts', 'tests/fixtures/nfc-presence-native-acceptance.ts'],
  },
  'platform/security/presence/routes.ts': {
    target: 'system/native/presence.module.ts',
    contracts: ['packages/contracts/src/presence.ts'],
    parityTests: ['tests/native-presence.test.ts', 'tests/nfc-presence-sdk.test.ts', 'tests/fixtures/nfc-presence-native-acceptance.ts'],
  },
  'platform/security/identities/http.ts': {
    target: 'system/native/identities.module.ts',
    contracts: ['packages/contracts/src/identities.ts'],
    parityTests: ['tests/native-identities.test.ts', 'tests/identities-sdk.test.ts', 'tests/fixtures/identities-native-acceptance.ts'],
  },
  'platform/security/identities/routes.ts': {
    target: 'system/native/identities.module.ts',
    contracts: ['packages/contracts/src/identities.ts'],
    parityTests: ['tests/native-identities.test.ts', 'tests/identities-sdk.test.ts', 'tests/fixtures/identities-native-acceptance.ts'],
  },
  'core/modules/organization/contacts/routes.ts': {
    target: 'system/native/contacts.module.ts',
    contracts: ['packages/contracts/src/contacts.ts'],
    parityTests: ['tests/native-contacts.test.ts', 'tests/contacts-sdk.test.ts', 'tests/fixtures/contacts-native-acceptance.ts'],
  },
  'core/logger/clientLog.routes.ts': {
    target: 'system/native/client-diagnostics.module.ts',
    contracts: ['packages/contracts/src/client-diagnostics.ts'],
    parityTests: ['tests/native-client-diagnostics.test.ts', 'tests/client-diagnostics-sdk.test.ts'],
  },
  'core/logger/operation-report.routes.ts': {
    target: 'system/native/client-diagnostics.module.ts',
    contracts: ['packages/contracts/src/client-diagnostics.ts'],
    parityTests: ['tests/native-client-diagnostics.test.ts', 'tests/client-diagnostics-sdk.test.ts'],
  },
  'system/routes/runtime.routes.ts': {
    target: 'system/native/runtime-status.module.ts',
    contracts: ['packages/contracts/src/runtime-status.ts'],
    parityTests: ['tests/native-runtime-status.test.ts', 'tests/fixtures/runtime-status-acceptance.ts'],
  },
} as const;
type Retirement = typeof retiredBackendAdapters[keyof typeof retiredBackendAdapters];
type ReplacementProof = { path: string; sha256: string };
const retirements = new Map<string, { replacement: ReplacementProof; contracts: ReplacementProof[]; parityTests: ReplacementProof[] }>();
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
const retirementFor = (source: string): Retirement | undefined => Object.hasOwn(retiredBackendAdapters, source)
  ? retiredBackendAdapters[source as keyof typeof retiredBackendAdapters] : undefined;
async function checkedReplacement(file: string): Promise<ReplacementProof> {
  assert.ok(tracked.has(file), 'Required native migration proof missing from Git delivery: ' + file);
  const content = await readFile(join(root, file));
  assert.ok(content.length > 0, 'Empty native migration proof: ' + file);
  return { path: file, sha256: sha256(content) };
}
async function checkRetirement(source: string, retirement: Retirement) {
  await assert.rejects(readFile(join(targetRoot, source)), { code: 'ENOENT' }, 'Retired adapter must be absent: ' + source);
  if (retirements.has(source)) return retirements.get(source)!;
  const replacement = await checkedReplacement('apps/backend/src/' + retirement.target);
  const implementation = await readFile(join(root, replacement.path), 'utf8');
  for (const decorator of ['Controller', 'Injectable', 'Module']) assert.match(implementation, new RegExp('@' + decorator + '\\('), replacement.path);
  assert.doesNotMatch(implementation, /\bRouter\s*\(/, 'Native replacement cannot recreate a functional router: ' + replacement.path);
  const proof = { replacement, contracts: await Promise.all(retirement.contracts.map(checkedReplacement)),
    parityTests: await Promise.all(retirement.parityTests.map(checkedReplacement)) };
  retirements.set(source, proof);
  return proof;
}
// This proves the working reference still matches its saved Git tree. The
// separate historical baseline verifier remains responsible for its old ref.
execFileSync('git', ['diff', '--exit-code', 'HEAD', '--', 'migration/typescript'], { cwd: root, stdio: 'pipe' });
const referenceGitTree = execFileSync('git', ['rev-parse', 'HEAD:migration/typescript'], { cwd: root, encoding: 'utf8' }).trim();
const files: Array<{ source: string; target: string; changed: boolean; sourceSha256: string; targetSha256: string;
  retiredAdapter?: { originalTarget: string; replacement: ReplacementProof; contracts: ReplacementProof[]; parityTests: ReplacementProof[] } }> = [];
for (const entry of await readdir(sourceRoot, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const source = relative(sourceRoot, join(entry.parentPath, entry.name)).replaceAll('\\', '/');
  const retirement = retirementFor(source);
  const target = retirement?.target ?? source.replace('core/http/express-runtime.ts', 'core/http/http-runtime.ts').replace('core/types/express.d.ts', 'core/types/http.d.ts');
  const [before, after] = await Promise.all([readFile(join(sourceRoot, source)), readFile(join(targetRoot, target))]);
  assert.doesNotMatch(after.toString(), /(?:from\s*|import\s*\(|require\s*\()['"](?:express|@nestjs\/platform-express|cors)['"]/, target);
  files.push({ source, target, changed: !before.equals(after), sourceSha256: sha256(before), targetSha256: sha256(after),
    ...(retirement ? { retiredAdapter: { originalTarget: source, ...await checkRetirement(source, retirement) } } : {}) });
}
assert.equal(files.length, 451, 'The immutable original backend source inventory changed');
assert.equal(retirements.size, Object.keys(retiredBackendAdapters).length, 'A retirement entry does not map an original backend file');
const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
for (const dependency of ['express', '@nestjs/platform-express', 'cors']) assert.ok(!lock.packages['node_modules/' + dependency], dependency);
const release = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
assert.equal(typeof release, 'string', 'Core package version must be a semantic version');
const version = semver.exec(release);
assert.ok(version && (!version[4] || version[4].split('.').every(part => !/^\d+$/.test(part) || !/^0\d/.test(part))), 'Invalid Core semantic version');
assert.equal(release, CORE_X_VERSION, 'Core package and API contract version differ');
for (const workspace of ['apps/api', 'apps/backend', 'apps/frontend', 'packages/contracts', 'packages/http']) {
  const metadata = JSON.parse(await readFile(join(root, workspace, 'package.json'), 'utf8'));
  assert.equal(metadata.version, release, workspace);
}
const result = { release: 'Bonni-Core-' + release, originalBackendSourceFiles: files.length,
  mappedSourceFiles: files.length, changedSourceFiles: files.filter(file => file.changed).length,
  retiredBackendAdapterFiles: retirements.size,
  referenceGitTree, referenceMatchesSavedHead: true,
  expressRuntimeInstalled: false, standardStueberlAppCompatibilityRequired: false,
  sourceMappingSha256: createHash('sha256').update(JSON.stringify(files)).digest('hex'), files };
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
    const retirement = source.endsWith('/backend') && name.startsWith('src/') ? retirementFor(name.slice(4)) : undefined;
    if (retirement) {
      await checkRetirement(name.slice(4), retirement);
      runtimeResources++;
      continue;
    }
    await readFile(join(root, candidate));
    assert.ok(tracked.has(candidate), 'Required resource missing from Git delivery: ' + candidate);
    runtimeResources++;
  }
}
await writeFile(join(root, 'docs/verification/porting-manifest.json'), JSON.stringify({ ...result,
  requiredOriginalRuntimeResources: runtimeResources, deliveryTracked: true }, null, 2) + '\n');
console.info(JSON.stringify({ release: result.release, mappedSourceFiles: files.length, changedSourceFiles: result.changedSourceFiles, expressRuntimeInstalled: false }));
console.info(JSON.stringify({ requiredOriginalRuntimeResources: runtimeResources, deliveryTracked: true }));
