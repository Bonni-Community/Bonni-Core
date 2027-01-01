import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
import { CORE_CONTAINER_PLATFORMS, canonicalPlatforms, platformDescriptor } from '../../apps/backend/scripts/deployment/core-x-container/platform-contract.mjs';
import { probePlan, seccompFileOption, validateCompose } from '../../apps/backend/scripts/deployment/core-x-container/host-policy-contract.mjs';
import { validatePreflightContext, assertRuntimePayloadIsolation, assertOwnedSyntheticImage, BUILT_TRUST, SOURCE_TRUST } from './core-x-container-preflight.mjs';
const root = new URL('../../', import.meta.url), hash = 'a'.repeat(64), nonce = 'b'.repeat(32), id = 'sha256:' + hash;
test('canonical release targets preserve native AMD64, add native ARM64 and reject unavailable ARMv7 without filtering', () => {
  assert.deepEqual(canonicalPlatforms(['linux/arm64', 'linux/amd64']), ['linux/amd64', 'linux/arm64']);
  assert.equal(platformDescriptor('linux/arm64').runner, 'ubuntu-24.04-arm');
  assert.equal(platformDescriptor('linux/arm64').nodeArch, 'arm64');
  assert.equal(platformDescriptor('linux/arm/v7', { allowUnavailable: true }).buildable, false);
  assert.throws(() => canonicalPlatforms(['linux/amd64', 'linux/arm/v7']), { code: 'CORE_CONTAINER_NODE24_ARMV7_UNAVAILABLE' });
  for (const value of [[], ['linux/amd64', 'linux/amd64'], ['arm64'], ['linux/arm64/v8'], 'linux/amd64, linux/arm64']) assert.throws(() => canonicalPlatforms(value));
  assert.equal(CORE_CONTAINER_PLATFORMS.length, 3);
});
test('native preflight rejects host/target disagreement and binds ARM64 runtime and cleanup identity', () => {
  const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'Bonni-Community/Bonni-Core', GITHUB_REF: 'refs/heads/x', GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', DATABASE_IMAGE: 'postgres@sha256:' + hash, PROXY_IMAGE: 'nginx@sha256:' + hash, BONNI_CONTAINER_PLATFORM: 'linux/arm64' };
  assert.ok(validatePreflightContext(env, 'linux', 'arm64', 24));
  assert.throws(() => validatePreflightContext(env, 'linux', 'x64', 24));
  assert.throws(() => validatePreflightContext({ ...env, BONNI_CONTAINER_PLATFORM: 'linux/arm/v7' }, 'linux', 'arm', 24), { code: 'CORE_CONTAINER_NODE24_ARMV7_UNAVAILABLE' });
  const tag = 'bonni-core-synthetic-ci-test:' + nonce, image = { Id: id, Os: 'linux', Architecture: 'arm64', RepoTags: [tag], Config: { Labels: { 'org.bonni.synthetic-preflight': nonce } } };
  assert.equal(assertOwnedSyntheticImage(image, tag, nonce, 'linux/arm64'), id);
  assert.throws(() => assertOwnedSyntheticImage(image, tag, nonce, 'linux/amd64'));
});
test('ARM64 policy preserves every existing isolation option and requires its own protected policy filename', async () => {
  const seccomp = JSON.parse(await readFile(new URL('deploy/core-x/addon-isolation/seccomp-arm64.json', root)));
  assert.deepEqual(seccomp.architectures, ['SCMP_ARCH_AARCH64']);
  assert.equal(seccomp.defaultAction, 'SCMP_ACT_ERRNO');
  const plan = probePlan({ imageId: id, name: 'bonni-addon-probe-' + 'c'.repeat(24), seccomp, abi: 4, seccompFile: '/p/seccomp-arm64.json' }).services['addon-probe'];
  assert.equal(plan.platform, 'linux/arm64'); assert.equal(plan.read_only, true); assert.deepEqual(plan.cap_drop, ['ALL']);
  assert.ok(plan.security_opt.includes('seccomp=/p/seccomp-arm64.json'));
  assert.throws(() => probePlan({ imageId: id, name: 'bonni-addon-probe-' + 'c'.repeat(24), seccomp, abi: 4, seccompFile: '/p/seccomp-amd64.json' }));
  assert.throws(() => seccompFileOption('/p/seccomp-arm64.json'));
  assert.equal(seccompFileOption('/p/seccomp-arm64.json', 'linux/arm64'), 'seccomp=/p/seccomp-arm64.json');
  const forbidden = ['mount', 'umount2', 'unshare', 'clone'];
  for (const syscall of forbidden) assert.ok(!seccomp.syscalls.some(rule => rule.names.includes(syscall) && rule.action === 'SCMP_ACT_ALLOW' && !rule.args?.length));
});
test('shell platform selection follows immutable image architecture and rejects a different native host', () => {
  const helper = new URL('../../deploy/core-x/addon-isolation/platform.sh', import.meta.url).pathname;
  const script = 'source "$1"; docker(){ printf "%s\\n" "$FIX_IMAGE"; }; uname(){ printf "%s\\n" "$FIX_HOST"; }; bonni_bind_platform "sha256:test" && bonni_require_native_platform && printf "%s|%s" "$BONNI_CONTAINER_PLATFORM" "$BONNI_SECCOMP_BASENAME"';
  const run = (image, host, target = '') => spawnSync('bash', ['-c', script, 'test', helper], { encoding: 'utf8', env: { ...process.env, FIX_IMAGE: image, FIX_HOST: host, BONNI_CONTAINER_PLATFORM: target } });
  assert.equal(run('linux/arm64', 'aarch64').stdout, 'linux/arm64|seccomp-arm64.json');
  assert.equal(run('linux/amd64', 'x86_64').stdout, 'linux/amd64|seccomp-amd64.json');
  for (const args of [['linux/arm64', 'x86_64'], ['linux/amd64', 'aarch64'], ['linux/arm', 'armv7l'], ['linux/arm64', 'aarch64', 'linux/amd64']]) assert.notEqual(run(...args).status, 0);
});
function compiledFilter(source) {
  const begin = source.indexOf('function seccompRules('), end = source.indexOf('\nasync function filterDescriptor()', begin);
  assert.ok(begin > 0 && end > begin);
  return new Function('process', 'unavailable', stripTypeScriptTypes(source.slice(begin, end)) + '\nreturn seccompRules;')({ arch: 'x64' }, () => { throw Error('unavailable'); });
}
function evaluate(filter, auditArch, nr, flags = 0, mmapFlags = 0) {
  const data = Buffer.alloc(64); data.writeUInt32LE(nr >>> 0); data.writeUInt32LE(auditArch >>> 0, 4); data.writeUInt32LE(flags >>> 0, 16); data.writeUInt32LE(mmapFlags >>> 0, 40);
  let accumulator = 0;
  for (let at = 0, steps = 0; steps++ < 1000;) {
    const offset = at * 8, op = filter.readUInt16LE(offset), jt = filter[offset + 2], jf = filter[offset + 3], value = filter.readUInt32LE(offset + 4);
    if (op === 0x20) { accumulator = data.readUInt32LE(value); at++; }
    else if (op === 0x06) return value;
    else if (op === 0x15) at += 1 + (accumulator === value ? jt : jf);
    else if (op === 0x35) at += 1 + (accumulator >= value ? jt : jf);
    else if (op === 0x45) at += 1 + ((accumulator & value) !== 0 ? jt : jf);
    else assert.fail('Unexpected BPF opcode');
  }
  assert.fail('Filter did not terminate');
}
test('native AArch64 BPF retains architecture, network, process and shared-memory denials with the same thread-only allowance', async () => {
  const source = await readFile(new URL('apps/backend/src/platform/module-manager/external-runtime/linux-sandbox.ts', root), 'utf8'), create = compiledFilter(source), filter = create('arm64');
  assert.equal(createHash('sha256').update(create('x64')).digest('hex'), 'ef280e6ab8d2fd6ceec53c143ba84ebe8ec8df625bfbcd58c1880f3105105265', 'Existing AMD64 BPF must remain byte-identical');
  assert.throws(() => create('arm'));
  const arch = 0xc00000b7, denied = 0x00050001, allowed = 0x7fff0000;
  assert.equal(evaluate(filter, 0xc000003e, 63), 0x80000000);
  assert.equal(evaluate(filter, arch, 63), allowed);
  for (const nr of [194, 196, 195, 198, 203, 202, 206, 207, 211, 212, 200, 201, 199, 190, 193, 191, 197, 186, 189, 188, 187, 117, 41, 51, 40, 39, 192, 217, 218, 219, 97, 242, 241, 243, 265, 269, 268, 270, 271, 279, 280, 282, 425, 426, 427, 428, 429, 430, 431, 432, 438, 442]) assert.equal(evaluate(filter, arch, nr), denied, 'syscall ' + nr);
  assert.equal(evaluate(filter, arch, 435), 0x00050026);
  assert.equal(evaluate(filter, arch, 220, 17), denied);
  assert.equal(evaluate(filter, arch, 220, 0x10000), allowed);
  assert.equal(evaluate(filter, arch, 222, 0, 1), denied);
  assert.equal(evaluate(filter, arch, 222, 0, 2), allowed);
});
