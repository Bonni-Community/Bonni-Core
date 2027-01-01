// Signature verification completes before argv, stdin or any policy is read.
import { CORE_INTEGRITY_RECEIPT } from '../../../dist/system/integrity/core-integrity-bootstrap.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { probePlan, probeResult, hostProof, ownedContainer, validateInspect, validateCompose, seccompFileOption, PROFILE } from './host-policy-contract.mjs';
try {
  const packageInfo = JSON.parse(await readFile(CORE_INTEGRITY_RECEIPT.root + '/package.json', 'utf8'));
  assert.equal(CORE_INTEGRITY_RECEIPT.version, packageInfo.version);
  const platform = { x64: 'linux/amd64', arm64: 'linux/arm64' }[process.arch]; assert.ok(platform);
  const policyFile = platform === 'linux/arm64' ? 'seccomp-arm64.json' : 'seccomp-amd64.json';
  const mode = process.argv[2];
  let seccompFile;
  if (process.argv.length !== 3) {
    assert.ok(mode === 'plan' || mode === 'compose');
    assert.equal(process.argv.length, 5); assert.equal(process.argv[3], '--seccomp-file');
    seccompFile = process.argv[4]; seccompFileOption(seccompFile, platform);
  }
  assert.ok(['profile', 'profile-check', 'seccomp-check', 'compose', 'plan', 'inspect', 'owned', 'probe-result', 'host-proof', 'profile-3', 'profile-4'].includes(mode));
  let input = Buffer.alloc(0);
  for await (const bytes of process.stdin) {
    assert.ok(input.length + bytes.length <= 4 * 1024 * 1024);
    input = Buffer.concat([input, bytes]);
  }
  if (mode === 'profile-3' || mode === 'profile-4') {
    const abi = mode.endsWith('3') ? 3 : 4;
    process.stdout.write(await readFile(new URL(`./addon-isolation-policy/apparmor-abi${abi}.profile`, import.meta.url), 'utf8'));
  } else {
  const value = JSON.parse(input.toString('utf8'));
  const seccomp = JSON.parse(await readFile(new URL('./addon-isolation-policy/' + policyFile, import.meta.url), 'utf8'));
  let result;
  if (mode === 'profile' || mode === 'profile-check') {
    assert.ok(value.abi === 3 || value.abi === 4);
    const expected = await readFile(new URL(`./addon-isolation-policy/apparmor-abi${value.abi}.profile`, import.meta.url), 'utf8');
    if (mode === 'profile-check') { assert.equal(value.content, expected); result = { valid: true }; }
    else result = { profile: PROFILE, content: expected };
  } else if (mode === 'seccomp-check') { assert.deepEqual(value, seccomp); result = { valid: true }; }
  else if (mode === 'plan') result = probePlan({ ...value, seccomp, seccompFile });
  else if (mode === 'compose') { validateCompose(value.config, value.imageId, seccomp, value.imageReference, seccompFile); result = { valid: true }; }
  else if (mode === 'inspect') result = { id: validateInspect(value.inspect, value.imageId, value.name, seccomp, value.imageConfig) };
  else if (mode === 'owned') result = { id: ownedContainer(value.inspect, value.imageId, value.name, value.id) };
  else if (mode === 'probe-result') result = probeResult(value);
  else result = hostProof(value);
  process.stdout.write(JSON.stringify(result) + '\n');
  }
} catch { console.error('BONNI_ADDON_HOST_POLICY_REJECTED'); process.exitCode = 1; }
