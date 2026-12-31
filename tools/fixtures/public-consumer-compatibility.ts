import { mkdir, mkdtemp, lstat, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type Pin = {
  moduleKey: string; version: string; sourcePath: string; backendEntry: string; execution: 'first-party';
  treeSha256: string; files: Array<{ path: string; sizeBytes: number; sha256: string }>;
};

/** Prepare only the six named historical consumer packages before sealing a
 * disposable test Core. Their original entry/manifest bytes remain mandatory;
 * the normal production loader subsequently verifies these exact signed pins.
 * This neither edits production policy nor enrolls an App/add-on signer. */
export async function preparePublicConsumerCompatibilityFixtures(input: { coreRoot: string }): Promise<void> {
  const coreRoot = await realpath(input.coreRoot), base = path.dirname(coreRoot), state = await lstat(base);
  if (path.basename(coreRoot) !== 'runtime' || !/^bonni-core-integrity-suite-[A-Za-z0-9]+$/u.test(path.basename(base))
    || !state.isDirectory() || state.isSymbolicLink() || state.uid !== process.getuid?.() || (state.mode & 0o077))
    throw new Error('PUBLIC_CONSUMER_FIXTURE_PRIVATE_DISTRIBUTION_REQUIRED');
  try { await lstat(path.join(coreRoot, 'CORE-INTEGRITY.json')); throw new Error('PUBLIC_CONSUMER_FIXTURE_PRESEAL_REQUIRED'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const fixtures = await import(pathToFileURL(path.join(coreRoot, 'tests/fixtures/public-consumer-packages.ts')).href) as
    typeof import('../../tests/fixtures/public-consumer-packages.ts');
  const helpers = await import(pathToFileURL(path.join(coreRoot, 'apps/backend/scripts/apps/app-package.mjs')).href) as {
    inventory(root: string): Promise<{ treeSha256: string; files: Pin['files'] }> };
  const moduleRoot = await mkdtemp(path.join(base, 'public-consumer-packages-'));
  try {
    const packages: Array<{ key: string; sourcePath: string; version: string; manifest: unknown; entry: string }> = [];
    for (const [fixture] of fixtures.registrations) {
      const { key } = fixture, name = key.split('.')[1]!, kind = key.startsWith('app.') ? 'app' : 'addon';
      const version = '0.1.1-x-DEV1+a', backendEntry = 'consumer.mjs';
      packages.push({ key, sourcePath: kind + '/' + name, version, entry: fixtures.apiPreservationEntry,
        manifest: { ...fixture, name, version, backend: { entry: backendEntry },
          metadata: { coreLine: 'x', database: { mode: 'none' }, ...fixture.metadata } } });
    }
    const app = { key: 'app.portcheck', kind: 'app', name: 'portcheck', version: '0.1.1-x-DEV1+a', backendEntry: 'consumer.mjs' };
    packages.push({ key: app.key, sourcePath: 'app/portcheck', version: app.version, entry: fixtures.serviceContractsEntry,
      manifest: { key: app.key, kind: app.kind, name: app.name, version: app.version, backend: { entry: app.backendEntry },
        dependsOn: Object.values(fixtures.requiredPorts).map(([id]) => 'core.' + id),
        metadata: { coreLine: 'x', database: { mode: 'none' }, moduleServices: { connections: ['app.stueberlapp'] },
          accessProfiles: [{ key: 'member', label: 'Member', permission: 'app.portcheck.member',
            workspace: 'member', usage: 'local', accountType: 'MEMBER' }] } } });
    if (packages.length !== 6 || new Set(packages.map(item => item.key)).size !== 6)
      throw new Error('PUBLIC_CONSUMER_FIXTURE_SELECTION_INVALID');
    const pins: Pin[] = [];
    for (const item of packages) {
      const root = path.join(moduleRoot, item.sourcePath); await mkdir(root, { recursive: true });
      await writeFile(path.join(root, 'module.manifest.json'), JSON.stringify(item.manifest), { flag: 'wx' });
      await writeFile(path.join(root, 'consumer.mjs'), item.entry, { flag: 'wx' });
      pins.push({ moduleKey: item.key, version: item.version, sourcePath: item.sourcePath, backendEntry: 'consumer.mjs',
        execution: 'first-party', ...await helpers.inventory(root) });
    }
    const policyFile = path.join(coreRoot, 'apps/MODULE-EXECUTION-POLICY.json'), file = await lstat(policyFile);
    if (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1 || await realpath(policyFile) !== policyFile)
      throw new Error('PUBLIC_CONSUMER_FIXTURE_POLICY_UNSAFE');
    const policy = JSON.parse(await readFile(policyFile, 'utf8')) as { schemaVersion: string; approvedBundlePins: Pin[] };
    if (policy.schemaVersion !== 'bonni.module-execution-policy/v1' || !Array.isArray(policy.approvedBundlePins)
      || policy.approvedBundlePins.some(pin => packages.some(item => item.key === pin.moduleKey)))
      throw new Error('PUBLIC_CONSUMER_FIXTURE_POLICY_CONFLICT');
    policy.approvedBundlePins.push(...pins);
    await writeFile(policyFile, JSON.stringify(policy, null, 2) + '\n');
  } finally { await rm(moduleRoot, { recursive: true, force: true }); }
}
