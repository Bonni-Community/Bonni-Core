import assert from 'node:assert/strict';
import { posix } from 'node:path';
export const PROFILE = 'bonni-core-addons-v1';
export const PROBE_ENTRY = '/opt/bonni/core/apps/backend/scripts/deployment/core-x-container/entrypoint.mjs';
export const PROBE_LABEL = 'bonni.addon-isolation-probe';
export const CHECKS = Object.freeze(['parentPolicy', 'immutablePackage', 'hostBootstrap', 'namespace',
  'emptyEnvironment', 'hostFileIsolation', 'readOnlyRoot', 'networkDenied', 'forkDenied', 'effectiveKernelLimits',
  'bufferLimit', 'sharedBufferLimit', 'tmpfsLimit', 'fileLimit', 'cpuLimit', 'nativeImageCache', 'cleanup']);
export const TMPFS = Object.freeze({ '/tmp': 'rw,nosuid,nodev,size=512m',
  '/run/bonni-module-images': 'rw,nosuid,nodev,exec,size=3g,uid=1000,gid=1000,mode=0700' });
export const IMAGE_ID = /^sha256:[a-f0-9]{64}$/u;
const NAME = /^bonni-addon-probe-[a-f0-9]{24}$/u;
const noEntries = value => value == null || (Array.isArray(value) ? value.length === 0 : Object.keys(value).length === 0);
const exact = (object, keys) => assert.deepEqual(Object.keys(object).sort(), [...keys].sort());
export function probeResult(value) {
  exact(value, ['schema', 'ready', 'profile', 'checks', 'failedChecks']);
  assert.equal(value.schema, 'bonni.addon-runtime-probe/v1');
  assert.equal(value.ready, true); assert.equal(value.profile, PROFILE);
  exact(value.checks, CHECKS); for (const name of CHECKS) assert.equal(value.checks[name], true);
  assert.deepEqual(value.failedChecks, []); return value;
}
export function hostProof(value, imageId) {
  exact(value, ['schema', 'ready', 'profile', 'imageId', 'abi', 'runtimeProbe']);
  assert.equal(value.schema, 'bonni.addon-host-policy/v1'); assert.equal(value.ready, true);
  assert.equal(value.profile, PROFILE); assert.match(value.imageId, IMAGE_ID);
  assert.ok(value.abi === 3 || value.abi === 4);
  if (imageId) assert.equal(value.imageId, imageId);
  probeResult(value.runtimeProbe); return value;
}
// Only the transport representation changes. Host policy bytes and Docker's
// effective inline profile are still validated independently before execution.
export function seccompPlatform(seccomp) {
  assert.ok(seccomp && Array.isArray(seccomp.architectures) && seccomp.architectures.length === 1);
  const platform = { SCMP_ARCH_X86_64: 'linux/amd64', SCMP_ARCH_AARCH64: 'linux/arm64' }[seccomp.architectures[0]];
  assert.ok(platform); return platform;
}
export function seccompFileOption(value, platform = 'linux/amd64') {
  assert.equal(typeof value, 'string');
  assert.ok(value.length > 0 && value.length <= 4096);
  assert.ok(!/[\\\0\r\n]/u.test(value));
  assert.ok(posix.isAbsolute(value)); assert.equal(posix.normalize(value), value);
  assert.ok(['linux/amd64', 'linux/arm64'].includes(platform));
  assert.equal(posix.basename(value), platform === 'linux/arm64' ? 'seccomp-arm64.json' : 'seccomp-amd64.json'); assert.ok(!value.endsWith('/'));
  return 'seccomp=' + value;
}
const seccompOption = (seccomp, file) => file === undefined
  ? 'seccomp=' + JSON.stringify(seccomp) : seccompFileOption(file, seccompPlatform(seccomp));
export function probePlan({ imageId, name, seccomp, abi, seccompFile }) {
  assert.match(imageId, IMAGE_ID); assert.match(name, NAME); assert.ok(abi === 3 || abi === 4);
  assert.equal(typeof seccomp, 'object');
  return { name: 'bonni-addon-probe', services: { 'addon-probe': {
    image: imageId, pull_policy: 'never', container_name: name, platform: seccompPlatform(seccomp), user: '1000:1000',
    entrypoint: ['node', PROBE_ENTRY], command: ['addon-probe'], init: true, restart: 'no',
    environment: { BONNI_ADDON_DOCKER_PROFILE: PROFILE },
    read_only: true, cap_drop: ['ALL'], security_opt: ['no-new-privileges:true', `apparmor=${PROFILE}`,
      seccompOption(seccomp, seccompFile), 'systempaths=unconfined'],
    network_mode: 'none', ipc: 'private', cgroup: 'private',
    tmpfs: Object.entries(TMPFS).map(([path, options]) => path + ':' + options),
    labels: { [PROBE_LABEL]: name }, healthcheck: { disable: true },
    logging: { driver: 'json-file', options: { 'max-size': '1m', 'max-file': '1' } },
  } } };
}
export function validateCompose(value, imageId, seccomp, imageReference = imageId, seccompFile) {
  for (const key of ['core', 'bootstrap', 'app-install']) {
    const service = value.services[key]; assert.ok(service);
    if (service.platform !== undefined) assert.equal(service.platform, seccompPlatform(seccomp));
    assert.deepEqual(service.command, [{ core: 'start', bootstrap: 'bootstrap', 'app-install': 'install-app' }[key]]);
    assert.ok(service.entrypoint == null);
    const envKeys = ['BONNI_SYSTEM_NAME', 'BONNI_ADDON_DOCKER_PROFILE'];
    if (key !== 'core') envKeys.push('BONNI_DATABASE_HOST', 'BONNI_DATABASE_NAME', 'BONNI_DATABASE_USER');
    if (key !== 'bootstrap') envKeys.push('DATABASE_URL');
    if (key === 'core') envKeys.push('PUBLIC_BASE_URL');
    exact(service.environment, envKeys);
    assert.ok(!service.network_mode); assert.ok(!service.uts); assert.ok(!service.pid);
    assert.ok(service.ipc == null || service.ipc === 'private');
    assert.ok(service.cgroup == null || service.cgroup === 'private');
    assert.ok(noEntries(service.group_add));
    assert.equal(service.volumes.length, 2);
    assert.deepEqual(service.volumes.map(entry => entry.target).sort(), ['/opt/bonni/core/modules', '/var/lib/bonni']);
    for (const entry of service.volumes) {
      assert.ok(entry.source === 'bonni' || entry.source === 'modules');
      const volume = value.volumes?.[entry.source]; assert.ok(volume);
      assert.ok(!volume.external); assert.ok(!volume.driver || volume.driver === 'local');
      assert.ok(noEntries(volume.driver_opts));
    }
    assert.match(imageReference, /^(?:sha256:[a-f0-9]{64}|[A-Za-z0-9./:_-]+@sha256:[a-f0-9]{64})$/u);
    assert.equal(service.image, imageReference);
    assert.equal(service.read_only, true); assert.deepEqual(service.cap_drop, ['ALL']);
    assert.equal(service.privileged ?? false, false); assert.ok(noEntries(service.cap_add));
    assert.ok(noEntries(service.devices)); assert.ok(noEntries(service.device_cgroup_rules));
    assert.ok(noEntries(service.sysctls)); assert.ok(noEntries(service.pid));
    assert.ok(noEntries(service.runtime)); assert.ok(noEntries(service.userns_mode));
    assert.equal(service.user ?? '1000:1000', '1000:1000');
    assert.deepEqual(service.security_opt, ['no-new-privileges:true', `apparmor=${PROFILE}`,
      seccompOption(seccomp, seccompFile), 'systempaths=unconfined']);
    const values = service.tmpfs;
    assert.ok(Array.isArray(values));
    assert.deepEqual([...values].sort(), Object.entries(TMPFS).map(([p, o]) => p + ':' + o).sort());
    assert.equal(service.environment.BONNI_ADDON_DOCKER_PROFILE, PROFILE);
    for (const entry of service.volumes ?? []) {
      const target = typeof entry === 'string' ? entry.split(':')[1] : entry.target;
      assert.ok(target === '/var/lib/bonni' || target === '/opt/bonni/core/modules');
      assert.equal(entry.type, 'volume');
    }
  }
  return true;
}
function tmpfsOptions(value) {
  return value.split(',').map(part => part === 'size=3221225472' ? 'size=3g'
    : part === 'size=536870912' ? 'size=512m' : part === 'mode=700' ? 'mode=0700' : part).sort();
}
export function ownedContainer(value, imageId, name, id) {
  assert.match(imageId, IMAGE_ID); assert.match(name, NAME);
  assert.match(value.Id, /^[a-f0-9]{64}$/u); if (id) assert.equal(value.Id, id);
  assert.equal(value.Name, '/' + name); assert.equal(value.Image, imageId);
  assert.equal(value.Config.Labels[PROBE_LABEL], name); return value.Id;
}
export function validateInspect(value, imageId, name, seccomp, imageConfig) {
  ownedContainer(value, imageId, name);
  const c = value.Config, h = value.HostConfig;
  assert.equal(value.State.Status, 'created'); assert.equal(value.State.Running, false);
  assert.equal(c.User, '1000:1000'); assert.deepEqual(c.Entrypoint, ['node', PROBE_ENTRY]);
  assert.deepEqual(c.Cmd, ['addon-probe']); assert.ok(noEntries(c.Volumes));
  assert.deepEqual(c.ExposedPorts ?? {}, imageConfig.ExposedPorts ?? {});
  assert.deepEqual(c.Healthcheck.Test, ['NONE']); assert.equal(c.WorkingDir, '/opt/bonni/core');
  assert.deepEqual([...c.Env].sort(), [...imageConfig.Env.filter(x => !x.startsWith('BONNI_ADDON_DOCKER_PROFILE=')),
    'BONNI_ADDON_DOCKER_PROFILE=' + PROFILE].sort());
  assert.equal(h.Privileged, false); assert.equal(h.ReadonlyRootfs, true); assert.equal(h.Init, true);
  assert.ok(noEntries(h.CapAdd)); assert.deepEqual(h.CapDrop, ['ALL']);
  assert.ok(noEntries(h.Binds)); assert.ok(noEntries(h.Mounts)); assert.ok(noEntries(value.Mounts));
  for (const key of ['Devices', 'DeviceRequests', 'DeviceCgroupRules', 'PortBindings', 'Sysctls', 'Links', 'ExtraHosts', 'GroupAdd',
    'VolumesFrom', 'MaskedPaths', 'ReadonlyPaths']) assert.ok(noEntries(h[key]), key);
  for (const key of ['PidMode', 'UTSMode', 'UsernsMode', 'CgroupParent']) assert.ok(!h[key], key);
  assert.equal(h.NetworkMode, 'none'); assert.equal(h.IpcMode, 'private'); assert.equal(h.CgroupnsMode, 'private');
  assert.equal(h.PublishAllPorts, false); assert.equal(h.RestartPolicy.Name, 'no');
  assert.equal(h.AutoRemove, false); assert.equal(h.LogConfig.Type, 'json-file');
  assert.deepEqual(h.LogConfig.Config, { 'max-size': '1m', 'max-file': '1' });
  const security = h.SecurityOpt; assert.equal(security.length, 3);
  assert.ok(security.includes('no-new-privileges:true') || security.includes('no-new-privileges'));
  assert.ok(security.includes('apparmor=' + PROFILE));
  const seccompEntry = security.find(x => x.startsWith('seccomp=')); assert.ok(seccompEntry);
  assert.deepEqual(JSON.parse(seccompEntry.slice(8)), seccomp);
  assert.deepEqual(Object.keys(h.Tmpfs).sort(), Object.keys(TMPFS).sort());
  for (const [path, options] of Object.entries(TMPFS)) assert.deepEqual(tmpfsOptions(h.Tmpfs[path]), tmpfsOptions(options));
  return value.Id;
}
