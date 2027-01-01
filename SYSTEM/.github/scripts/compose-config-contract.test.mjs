// Real Compose config processing plus the unchanged pure host-policy contract.
// This never starts a daemon/container, resolves image digests, pulls or pushes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROFILE, validateCompose } from '../../apps/backend/scripts/deployment/core-x-container/host-policy-contract.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const deployment = path.join(root, 'deploy/core-x');
const contractPath = path.join(root, 'apps/backend/scripts/deployment/core-x-container/host-policy-contract.mjs');
const protectedPolicy = path.join(root, 'apps/backend/scripts/deployment/core-x-container/addon-isolation-policy/seccomp-amd64.json');
const hash = data => createHash('sha256').update(data).digest('hex');
const pinnedPolicyBytes = await readFile(protectedPolicy), pinnedSeccomp = JSON.parse(pinnedPolicyBytes);
const image = 'sha256:' + 'a'.repeat(64), services = ['core', 'bootstrap', 'app-install'];
const known = new Map([
  ['486b3ffc0f806ca2efbc430cef89955386011662f0c76bad17c103d059cfa9cf', { size: 75108694, version: 'v2.38.2' }],
  ['cf2713394ca63900da5d00e0be12045634cea93a504e1ab2f2ae24eed7f2d359', { size: 33692701, version: 'v5.8.1' }],
]);
const binaries = [], args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) {
  assert.equal(args[i], '--compose', 'only repeated --compose /absolute/binary is supported');
  assert.ok(path.isAbsolute(args[i + 1] ?? ''), 'Compose binary path must be absolute');
  const file = args[i + 1], bytes = await readFile(file), sha256 = hash(bytes), pin = known.get(sha256);
  assert.ok(pin, 'explicit local Compose binary must match a reviewed official release');
  assert.equal(bytes.length, pin.size);
  assert.ok((await stat(file)).isFile());
  binaries.push({ command: file, prefix: [], sha256, size: bytes.length, expectedVersion: pin.version });
}
if (!binaries.length) binaries.push({ command: 'docker', prefix: ['compose'] });

const checks = [], versions = [];
const scratch = await mkdtemp(path.join(os.tmpdir(), 'bonni-real-compose-contract-'));
try {
  const fixture = await realpath(scratch), unrelated = path.join(fixture, 'unrelated-cwd');
  await mkdir(unrelated);
  const alias = path.join(fixture, 'symlink-project'); await symlink(fixture, alias, 'dir');
  await cp(path.join(deployment, 'compose.yaml'), path.join(fixture, 'compose.yaml'));
  await cp(path.join(deployment, 'nginx.conf'), path.join(fixture, 'nginx.conf'));
  await cp(path.join(deployment, 'addon-isolation'), path.join(fixture, 'addon-isolation'), { recursive: true });
  const policyFile = await realpath(path.join(fixture, 'addon-isolation/seccomp-amd64.json'));
  assert.deepEqual(JSON.parse(await readFile(policyFile)), pinnedSeccomp, 'copied policy must match protected original before config');
  await mkdir(path.join(fixture, '.secrets'), { mode: 0o700 });
  for (const name of ['database-password', 'master-key', 'admin-password']) await writeFile(path.join(fixture, '.secrets', name), 'synthetic-compose-contract-only\n', { mode: 0o600 });
  const envFile = path.join(fixture, 'release.env');
  await writeFile(envFile, [
    'BONNI_CORE_IMAGE=' + image,
    'BONNI_DATABASE_IMAGE=postgres@sha256:' + 'b'.repeat(64),
    'BONNI_PROXY_IMAGE=nginx@sha256:' + 'c'.repeat(64),
    'BONNI_HTTP_BIND=127.0.0.1', 'BONNI_HTTP_PORT=0', 'BONNI_SYSTEM_NAME=Synthetic-Compose-Contract',
    'BONNI_PULL_POLICY=never', '',
  ].join('\n'));
  const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => ['PATH','HOME','TMPDIR','TMP','TEMP','LANG','LC_ALL','TZ','LD_LIBRARY_PATH'].includes(key)));
  const cliFixture = path.join(fixture, 'protected-cli');
  await cp(path.dirname(contractPath), cliFixture, { recursive: true });
  const cliFile = path.join(cliFixture, 'host-policy.mjs'), cliSource = await readFile(cliFile, 'utf8');
  const receiptImport = "import { CORE_INTEGRITY_RECEIPT } from '../../../dist/system/integrity/core-integrity-bootstrap.js';";
  assert.equal(cliSource.split(receiptImport).length, 2);
  // Private fixture only: retain actual policy comparison and contract code;
  // signature acceptance is independently enforced by the real container run.
  await writeFile(path.join(fixture, 'package.json'), JSON.stringify({ version: '0.1.24' }));
  await writeFile(cliFile, cliSource.replace(receiptImport, 'const CORE_INTEGRITY_RECEIPT = ' + JSON.stringify({ version: '0.1.24', root: fixture }) + ';').replace('[process.arch]', "['x64']"));
  const checked = async config => {
    const policyCheck = spawnSync(process.execPath, [cliFile, 'seccomp-check'],
      { input: await readFile(policyFile), encoding: 'utf8', timeout: 30000 });
    assert.equal(policyCheck.status, 0, 'copied policy rejected by actual seccomp-check CLI');
    return validateCompose(config, image, pinnedSeccomp, image, policyFile);
  };
  for (const binary of binaries) {
    const env = { ...baseEnv, DOCKER_HOST: 'unix://' + path.join(fixture, 'no-daemon.sock') };
    const version = execFileSync(binary.command, [...binary.prefix, 'version', '--short'], { cwd: root, env, encoding: 'utf8', timeout: 30000 }).trim();
    if (binary.expectedVersion) assert.equal(version.replace(/^v/u, ''), binary.expectedVersion.slice(1));
    versions.push({ command: binary.command, version, ...(binary.sha256 ? { sha256: binary.sha256, bytes: binary.size } : { source: 'CI runner docker compose' }) });
    for (const abi of [3, 4]) {
      const config = ({ cwd = root, policy = policyFile, overlay = true, projectDirectory = fixture, maintenance = true } = {}) => {
        const input = [...binary.prefix, '--project-name', 'bonni-contract', '--project-directory', projectDirectory, '--env-file', envFile,
          '-f', path.join(fixture, 'compose.yaml'), ...(overlay ? ['-f', path.join(fixture, `addon-isolation/compose-abi${abi}.yaml`)] : []),
          ...(maintenance ? ['--profile', 'maintenance'] : []), 'config', '--format', 'json'];
        const environment = { ...env, ...(policy === undefined ? {} : { BONNI_ADDON_SECCOMP_FILE: policy }) };
        return spawnSync(binary.command, input, { cwd, env: environment, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
      };
      let reference;
      for (const [label, cwd] of [['repo-root', root], ['unrelated', unrelated]]) {
        const result = config({ cwd });
        assert.equal(result.status, 0, `${version} ABI${abi} ${label} config failed: ${result.stderr}`);
        const actual = JSON.parse(result.stdout);
        await checked(actual);
        for (const service of services) assert.deepEqual(actual.services[service].security_opt,
          ['no-new-privileges:true', `apparmor=${PROFILE}`, 'seccomp=' + policyFile, 'systempaths=unconfined']);
        if (reference) assert.deepEqual(actual, reference, 'config must not depend on process cwd');
        else reference = actual;
        checks.push(`${version}: ABI${abi} actual config and unchanged validator from ${label}`);
      }
      // Explicitly remove the policy variable rather than inheriting caller configuration.
      const linked = config({ cwd: alias, projectDirectory: alias });
      assert.equal(linked.status, 0, linked.stderr);
      await checked(JSON.parse(linked.stdout));
      checks.push(`${version}: ABI${abi} symlink project directory and cwd keep physical verified policy`);
      const inactive = config({ maintenance: false });
      assert.equal(inactive.status, 0, inactive.stderr);
      assert.equal(JSON.parse(inactive.stdout).services['app-install'], undefined);
      await assert.rejects(checked(JSON.parse(inactive.stdout)));
      checks.push(`${version}: ABI${abi} actual missing maintenance profile drops app-install and is rejected`);
      const missingEnv = { ...env }; delete missingEnv.BONNI_ADDON_SECCOMP_FILE;
      const missing = spawnSync(binary.command, [...binary.prefix, '--project-directory', fixture, '--env-file', envFile,
        '-f', path.join(fixture, 'compose.yaml'), '-f', path.join(fixture, `addon-isolation/compose-abi${abi}.yaml`),
        '--profile', 'maintenance', 'config', '--format', 'json'], { cwd: unrelated, env: missingEnv, encoding: 'utf8', timeout: 30000 });
      assert.notEqual(missing.status, 0, 'missing verified policy variable must stop actual Compose config');
      checks.push(`${version}: ABI${abi} missing verified policy variable stops Compose`);
      const wrong = config({ policy: path.join(fixture, 'foreign/seccomp-amd64.json') });
      assert.equal(wrong.status, 0, wrong.stderr);
      await assert.rejects(checked(JSON.parse(wrong.stdout)));
      checks.push(`${version}: ABI${abi} wrong absolute policy path rejected by unchanged validator`);
      const relative = config({ policy: './addon-isolation/seccomp-amd64.json' });
      assert.equal(relative.status, 0, relative.stderr);
      await assert.rejects(checked(JSON.parse(relative.stdout)));
      checks.push(`${version}: ABI${abi} relative policy path rejected by unchanged validator`);
      const noOverlay = config({ overlay: false });
      assert.equal(noOverlay.status, 0, noOverlay.stderr);
      await assert.rejects(checked(JSON.parse(noOverlay.stdout)));
      checks.push(`${version}: ABI${abi} missing isolation overlay rejected by unchanged validator`);
      const missingProfile = structuredClone(reference);
      delete missingProfile.services.core.environment.BONNI_ADDON_DOCKER_PROFILE;
      await assert.rejects(checked(missingProfile));
      checks.push(`${version}: ABI${abi} missing required addon profile rejected by unchanged validator`);
      await writeFile(policyFile, JSON.stringify({ ...pinnedSeccomp, defaultAction: 'SCMP_ACT_ALLOW' }));
      await assert.rejects(checked(reference), /copied policy rejected by actual seccomp-check CLI/u);
      await writeFile(policyFile, pinnedPolicyBytes);
      checks.push(`${version}: ABI${abi} policy tampering rejected by actual seccomp-check before pure config validation`);
    }
  }
  console.log(JSON.stringify({ schema: 'bonni.actual-compose-config-contract/v1', ok: true, passed: checks.length, failed: 0,
    composeProcessesExecuted: true, daemonExecuted: false, containersStarted: 0, registryOperations: 0,
    protectedValidatorModified: false, privateCliReceiptImportStubbed: true, validatorSha256: hash(await readFile(contractPath)), protectedPolicySha256: hash(pinnedPolicyBytes),
    testSha256: hash(await readFile(fileURLToPath(import.meta.url))), versions, checks }, null, 2));
} finally { await rm(scratch, { recursive: true, force: true }); }
