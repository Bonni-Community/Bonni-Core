import assert from 'node:assert/strict';
import test from 'node:test';
import { ADDON_DOCKER_PROFILE, assertAddonParentPolicy, assertDockerParentKernelState, cpuThermalReadDenials, REQUIRED_CORE_READ_DENIALS, REQUIRED_CORE_WRITE_DENIALS } from '../apps/backend/src/platform/module-manager/external-runtime/parent-policy.ts';
const status = ['Uid:\t1000\t1000\t1000\t1000', 'Gid:\t1000\t1000\t1000\t1000', ...['Eff', 'Bnd', 'Prm', 'Inh', 'Amb'].map(key => `Cap${key}:\t0000000000000000`), 'NoNewPrivs:\t1', 'Seccomp:\t2'].join('\n');
test('parent policy requires exact profile, UID/GID, every capability set and enforced kernel policy', () => {
  assert.doesNotThrow(() => assertDockerParentKernelState(status, `${ADDON_DOCKER_PROFILE} (enforce)\n`));
  for (const [field, replacement] of [['Uid', '1000\t0\t1000\t1000'], ['Gid', '1001\t1000\t1000\t1000'], ...['Eff', 'Bnd', 'Prm', 'Inh', 'Amb'].map(key => [`Cap${key}`, '0000000000000001']), ['NoNewPrivs', '0'], ['Seccomp', '0']]) {
    assert.throws(() => assertDockerParentKernelState(status.replace(new RegExp(`^${field}:.*$`, 'm'), `${field}:\t${replacement}`), `${ADDON_DOCKER_PROFILE} (enforce)`), { code: 'MODULE_SANDBOX_UNAVAILABLE' });
  }
  for (const label of ['unconfined', `${ADDON_DOCKER_PROFILE} (complain)`, `${ADDON_DOCKER_PROFILE}-other (enforce)`, '']) assert.throws(() => assertDockerParentKernelState(status, label), { code: 'MODULE_SANDBOX_UNAVAILABLE' });
});
test('docker opt-in never treats arbitrary values as native mode', async () => {
  const previous = process.env.BONNI_ADDON_DOCKER_PROFILE;
  try {
    delete process.env.BONNI_ADDON_DOCKER_PROFILE; assert.equal(await assertAddonParentPolicy(), 'native');
    for (const value of ['', 'native', 'false', 'unconfined', 'arbitrary-synthetic-secret']) {
      process.env.BONNI_ADDON_DOCKER_PROFILE = value;
      await assert.rejects(assertAddonParentPolicy(), error => (error as { code?: string }).code === 'MODULE_SANDBOX_UNAVAILABLE' && !String(error).includes(value || 'SECRET_EMPTY_VALUE'));
    }
  } finally { if (previous === undefined) delete process.env.BONNI_ADDON_DOCKER_PROFILE; else process.env.BONNI_ADDON_DOCKER_PROFILE = previous; }
});
test('backend denial inventory equals the generated Docker parent profile inventory', async () => {
  // @ts-expect-error The deployment generator is deliberately plain MJS.
  const policy = await import('../deploy/core-x/addon-isolation/policy-definition.mjs');
  assert.deepEqual([...REQUIRED_CORE_READ_DENIALS], policy.REQUIRED_CORE_READ_DENIALS);
  assert.deepEqual([...REQUIRED_CORE_WRITE_DENIALS], policy.REQUIRED_CORE_WRITE_DENIALS);
});

test('CPU thermal-denial paths include only exact numeric CPU directories', () => {
  assert.deepEqual(cpuThermalReadDenials(['cpu0', 'cpu12', 'cpu1', 'cpufreq', 'cpuidle', 'cpu', 'cpuX', 'cpu0/../../escape', '../cpu8', 'cpu12']), [
    '/sys/devices/system/cpu/cpu0/thermal_throttle', '/sys/devices/system/cpu/cpu1/thermal_throttle', '/sys/devices/system/cpu/cpu12/thermal_throttle',
  ]);
});

test('parent policy probes every numeric CPU thermal directory without reading or writing it', async () => {
  const { readFile } = await import('node:fs/promises');
  const ts = (await import('typescript')).default;
  const source = await readFile(new URL('../apps/backend/src/platform/module-manager/external-runtime/parent-policy.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('parent-policy.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const compiled = ts.transpileModule(['unavailable', 'assertOpenDenied', 'assertAddonParentPolicy'].map(name => {
    const node = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(node); return node.getText(tree).replace(/^export\s+/, '');
  }).join('\n'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } }).outputText;
  const { constants } = await import('node:fs');
  function policy(allowedCpu?: string, enumerationError?: string) {
    const calls: Array<{ file: string; flags: number }> = []; let closed = 0;
    const bindings = { constants, ADDON_DOCKER_PROFILE, assertDockerParentKernelState, cpuThermalReadDenials, REQUIRED_CORE_WRITE_DENIALS, REQUIRED_CORE_READ_DENIALS,
      process: { platform: 'linux', env: { BONNI_ADDON_DOCKER_PROFILE: ADDON_DOCKER_PROFILE } },
      async readFile(file: string) { return file === '/proc/self/status' ? status : `${ADDON_DOCKER_PROFILE} (enforce)`; },
      async readdir(file: string) { assert.equal(file, '/sys/devices/system/cpu'); if (enumerationError) throw Object.assign(Error('enumeration'), { code: enumerationError }); return ['cpu0', 'cpu99', 'cpufreq', '../cpu8']; },
      async open(file: string, flags: number) {
        calls.push({ file, flags });
        if (file === allowedCpu) return { async close() { closed++; } };
        throw Object.assign(Error('denied'), { code: 'EACCES' });
      },
    };
    const run = new Function(...Object.keys(bindings), `${compiled}\nreturn assertAddonParentPolicy;`)(...Object.values(bindings)) as () => Promise<string>;
    return { run, calls, closed: () => closed };
  }
  const valid = policy(); assert.equal(await valid.run(), ADDON_DOCKER_PROFILE);
  const cpu = valid.calls.filter(call => call.file.includes('/sys/devices/system/cpu/'));
  assert.deepEqual(cpu.map(call => call.file), ['/sys/devices/system/cpu/cpu0/thermal_throttle', '/sys/devices/system/cpu/cpu99/thermal_throttle']);
  for (const call of cpu) {
    assert.equal(call.flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_TRUNC), 0);
    assert.equal(call.flags & constants.O_NOFOLLOW, constants.O_NOFOLLOW);
    assert.equal(call.flags & constants.O_NONBLOCK, constants.O_NONBLOCK);
  }
  const missingDenial = policy('/sys/devices/system/cpu/cpu99/thermal_throttle');
  await assert.rejects(missingDenial.run(), { code: 'MODULE_SANDBOX_UNAVAILABLE' }); assert.equal(missingDenial.closed(), 1);
  await assert.rejects(policy(undefined, 'EACCES').run(), { code: 'MODULE_SANDBOX_UNAVAILABLE' });
  assert.equal(await policy(undefined, 'ENOENT').run(), ADDON_DOCKER_PROFILE);
  for (const abi of ['3', '4']) {
    const profile = await readFile(new URL(`../deploy/core-x/addon-isolation/apparmor-abi${abi}.profile`, import.meta.url), 'utf8');
    assert.ok(profile.includes('deny /sys/devices/system/cpu/cpu*/thermal_throttle{,/**} rwklx,'));
  }
});
