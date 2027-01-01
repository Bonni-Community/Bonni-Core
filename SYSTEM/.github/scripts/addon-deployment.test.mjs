import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { PROFILE, PROBE_ENTRY, PROBE_LABEL, CHECKS, TMPFS, probePlan, probeResult, hostProof,
  ownedContainer, validateInspect, validateCompose, seccompFileOption } from '../../apps/backend/scripts/deployment/core-x-container/host-policy-contract.mjs';
import { REQUIRED_CORE_READ_DENIALS, REQUIRED_CORE_WRITE_DENIALS } from '../../deploy/core-x/addon-isolation/policy-definition.mjs';
// Synthetic daemon data proves validator/control flow only, not Docker/kernel acceptance.
const root = fileURLToPath(new URL('../..', import.meta.url));
const policyRoot = path.join(root, 'deploy/core-x/addon-isolation');
const protectedRoot = path.join(root, 'apps/backend/scripts/deployment/core-x-container');
const seccomp = JSON.parse(await readFile(path.join(policyRoot, 'seccomp-amd64.json'), 'utf8'));
const imageId = 'sha256:' + 'a'.repeat(64), otherImage = 'sha256:' + 'b'.repeat(64);
const name = 'bonni-addon-probe-' + 'c'.repeat(24), containerId = 'd'.repeat(64);
const imageConfig = { Env: ['PATH=/usr/bin:/bin', 'NODE_ENV=production', 'BONNI_ADDON_DOCKER_PROFILE=old'], ExposedPorts: { '3110/tcp': {} } };
const copy = value => structuredClone(value);
const receipt = () => ({ schema: 'bonni.addon-runtime-probe/v1', ready: true, profile: PROFILE,
  checks: Object.fromEntries(CHECKS.map(name => [name, true])), failedChecks: [] });
const proof = () => ({ schema: 'bonni.addon-host-policy/v1', ready: true, profile: PROFILE, imageId, abi: 4, runtimeProbe: receipt() });
const security = () => ['no-new-privileges:true', 'apparmor=' + PROFILE, 'seccomp=' + JSON.stringify(seccomp)];
function inspected() {
  return { Id: containerId, Name: '/' + name, Image: imageId, State: { Status: 'created', Running: false },
    Config: { User: '1000:1000', Entrypoint: ['node', PROBE_ENTRY], Cmd: ['addon-probe'], WorkingDir: '/opt/bonni/core',
      Labels: { [PROBE_LABEL]: name }, Volumes: null, ExposedPorts: copy(imageConfig.ExposedPorts), Healthcheck: { Test: ['NONE'] },
      Env: [...imageConfig.Env.filter(value => !value.startsWith('BONNI_ADDON_DOCKER_PROFILE=')), 'BONNI_ADDON_DOCKER_PROFILE=' + PROFILE] },
    HostConfig: { Privileged: false, ReadonlyRootfs: true, Init: true, CapAdd: null, CapDrop: ['ALL'], Binds: null, Mounts: null,
      NetworkMode: 'none', IpcMode: 'private', CgroupnsMode: 'private', PublishAllPorts: false, RestartPolicy: { Name: 'no' }, AutoRemove: false,
      LogConfig: { Type: 'json-file', Config: { 'max-size': '1m', 'max-file': '1' } }, SecurityOpt: security(), Tmpfs: copy(TMPFS) }, Mounts: [] };
}
function composeConfig() {
  const service = { image: imageId, read_only: true, cap_drop: ['ALL'], user: '1000:1000', environment: { BONNI_ADDON_DOCKER_PROFILE: PROFILE },
    security_opt: [...security(), 'systempaths=unconfined'], tmpfs: Object.entries(TMPFS).map(([p, o]) => p + ':' + o),
    volumes: [{ type: 'volume', source: 'bonni', target: '/var/lib/bonni' }, { type: 'volume', source: 'modules', target: '/opt/bonni/core/modules' }] };
  return { services: Object.fromEntries(['core', 'bootstrap', 'app-install'].map(key => [key, {
    ...copy(service), command: [{ core: 'start', bootstrap: 'bootstrap', 'app-install': 'install-app' }[key]],
    environment: { BONNI_SYSTEM_NAME: 'Synthetic', BONNI_ADDON_DOCKER_PROFILE: PROFILE,
      ...(key !== 'core' ? { BONNI_DATABASE_HOST: 'database', BONNI_DATABASE_NAME: 'bonni_core', BONNI_DATABASE_USER: 'bonni_bootstrap' } : {}),
      ...(key !== 'bootstrap' ? { DATABASE_URL: 'postgresql://bonni_no_fallback@database:5432/bonni_core?schema=core' } : {}),
      ...(key === 'core' ? { PUBLIC_BASE_URL: '' } : {}) },
  }])), volumes: { bonni: {}, modules: {} } };
}
function mutate(value, pathname, replacement) {
  const keys = pathname.split('.'); let object = value;
  for (const key of keys.slice(0, -1)) object = object[key];
  object[keys.at(-1)] = replacement; return value;
}
test('probe plan pins the offline image and complete secret-free isolation envelope', () => {
  for (const abi of [3, 4]) {
    const service = probePlan({ imageId, name, seccomp, abi }).services['addon-probe'];
    for (const [field, expected] of Object.entries({ image: imageId, pull_policy: 'never', container_name: name,
      user: '1000:1000', platform: 'linux/amd64', network_mode: 'none', ipc: 'private', cgroup: 'private', read_only: true, init: true, restart: 'no' })) assert.equal(service[field], expected, field);
    assert.deepEqual(service.entrypoint, ['node', PROBE_ENTRY]); assert.deepEqual(service.command, ['addon-probe']);
    assert.deepEqual(service.cap_drop, ['ALL']); assert.deepEqual(service.environment, { BONNI_ADDON_DOCKER_PROFILE: PROFILE });
    assert.deepEqual(service.labels, { [PROBE_LABEL]: name }); assert.deepEqual(service.healthcheck, { disable: true });
    assert.deepEqual(service.logging, { driver: 'json-file', options: { 'max-size': '1m', 'max-file': '1' } });
    assert.deepEqual(service.tmpfs, Object.entries(TMPFS).map(([p, o]) => p + ':' + o));
    assert.deepEqual(service.security_opt, [...security(), 'systempaths=unconfined']);
    for (const field of ['volumes', 'secrets', 'env_file', 'ports', 'privileged', 'devices', 'cap_add']) assert.equal(Object.hasOwn(service, field), false, field);
  }
  for (const value of ['mutable:latest', 'sha256:' + 'A'.repeat(64), otherImage + '\n', 'sha256:abc']) assert.throws(() => probePlan({ imageId: value, name, seccomp, abi: 4 }));
  for (const value of ['foreign-container', name + '/escape', name + '\n']) assert.throws(() => probePlan({ imageId, name: value, seccomp, abi: 4 }));
  for (const value of [2, 5, '4', null, undefined]) assert.throws(() => probePlan({ imageId, name, seccomp, abi: value }));
});
test('probe receipt accepts exactly seventeen named true booleans and no diagnostic payload', () => {
  assert.equal(CHECKS.length, 17); assert.equal(new Set(CHECKS).size, 17); assert.deepEqual(probeResult(receipt()), receipt());
  for (const check of CHECKS) {
    for (const value of [false, 1, 'true', null, [], {}]) assert.throws(() => probeResult(mutate(receipt(), 'checks.' + check, value)), undefined, check);
    const missing = receipt(); delete missing.checks[check]; assert.throws(() => probeResult(missing), undefined, check);
  }
  for (const value of [{ ...receipt(), ready: false }, { ...receipt(), profile: 'native' }, { ...receipt(), schema: 'other' },
    { ...receipt(), failedChecks: ['cleanup'] }, { ...receipt(), failedChecks: {} }, { ...receipt(), privateRoot: '/private' },
    { ...receipt(), checks: { ...receipt().checks, additional: true } }]) assert.throws(() => probeResult(value));
});
test('host proof binds image, allowed ABI, enforced profile and complete runtime receipt', () => {
  assert.equal(hostProof(proof(), imageId).imageId, imageId); assert.throws(() => hostProof(proof(), otherImage));
  for (const [field, values] of Object.entries({ imageId: ['mutable:latest', 'sha256:short'], abi: [0, 2, 5, '4'],
    profile: ['docker-default', 'unconfined', 'native'], ready: [false, 1], schema: ['other'] })) {
    for (const value of values) assert.throws(() => hostProof({ ...proof(), [field]: value }, imageId), undefined, field);
  }
  assert.throws(() => hostProof({ ...proof(), secret: 'FORBIDDEN' }, imageId));
  assert.throws(() => hostProof({ ...proof(), runtimeProbe: { ...receipt(), checks: { cleanup: true } } }, imageId));
});
test('container ownership requires the exact ID, name, image and unpredictable probe label', () => {
  assert.equal(ownedContainer(inspected(), imageId, name, containerId), containerId);
  for (const [field, value] of [['Id', 'short'], ['Id', 'e'.repeat(64)], ['Name', '/foreign'], ['Image', otherImage]]) assert.throws(() => ownedContainer(mutate(inspected(), field, value), imageId, name, containerId), undefined, field);
  for (const value of ['foreign', undefined]) { const changed = inspected(); changed.Config.Labels[PROBE_LABEL] = value; assert.throws(() => ownedContainer(changed, imageId, name)); }
});
test('inspect accepts only the created offline container and rejects altered execution identity', () => {
  assert.equal(validateInspect(inspected(), imageId, name, seccomp, imageConfig), containerId);
  for (const [field, value] of [['State.Status', 'running'], ['State.Running', true], ['Config.User', '0:0'], ['Config.User', '1000:0'],
    ['Config.Entrypoint', ['sh', '-c']], ['Config.Cmd', ['start']], ['Config.WorkingDir', '/tmp'], ['Config.Healthcheck.Test', ['CMD', 'sh']], ['Config.ExposedPorts', { '1234/tcp': {} }]]) assert.throws(() => validateInspect(mutate(inspected(), field, value), imageId, name, seccomp, imageConfig), undefined, field);
});
test('inspect rejects privilege, capabilities, other seccomp/AppArmor profiles and namespace changes', () => {
  for (const [field, value] of [['Privileged', true], ['ReadonlyRootfs', false], ['Init', false], ['CapAdd', ['SYS_ADMIN']], ['CapDrop', []],
    ['NetworkMode', 'host'], ['IpcMode', 'host'], ['CgroupnsMode', 'host'], ['PidMode', 'host'], ['UTSMode', 'host'], ['UsernsMode', 'host'],
    ['CgroupParent', '/foreign'], ['PublishAllPorts', true], ['RestartPolicy', { Name: 'always' }], ['AutoRemove', true], ['LogConfig', { Type: 'none' }],
    ['SecurityOpt', ['apparmor=unconfined', 'seccomp=unconfined', 'no-new-privileges']],
    ['SecurityOpt', ['no-new-privileges', 'apparmor=' + PROFILE, 'seccomp=' + JSON.stringify({ ...seccomp, defaultAction: 'SCMP_ACT_ALLOW' })]],
    ['SecurityOpt', ['no-new-privileges', 'apparmor=' + PROFILE]], ['SecurityOpt', [...security(), 'label=disable']]]) assert.throws(() => validateInspect(mutate(inspected(), 'HostConfig.' + field, value), imageId, name, seccomp, imageConfig), undefined, field);
});
test('inspect rejects host binds, volumes, devices, ports, environment injection and tmpfs drift', () => {
  for (const field of ['Binds', 'Mounts', 'Devices', 'DeviceRequests', 'DeviceCgroupRules', 'PortBindings', 'Sysctls', 'Links', 'ExtraHosts', 'GroupAdd', 'VolumesFrom', 'MaskedPaths', 'ReadonlyPaths']) assert.throws(() => validateInspect(mutate(inspected(), 'HostConfig.' + field, ['/host']), imageId, name, seccomp, imageConfig), undefined, field);
  for (const [field, value] of [['Mounts', [{ Source: '/host', Destination: '/run/secrets' }]], ['Config.Volumes', { '/secret': {} }],
    ['Config.Env', [...inspected().Config.Env, 'DATABASE_URL=postgresql://SYNTHETIC']], ['Config.Env', [...inspected().Config.Env, 'MASTER_KEY=SYNTHETIC']],
    ['Config.Env', [...inspected().Config.Env, 'NODE_OPTIONS=--require=/host/evil']], ['HostConfig.Tmpfs', { ...TMPFS, '/host': 'rw' }], ['HostConfig.Tmpfs', { ...TMPFS, '/tmp': 'rw,size=4g' }]]) assert.throws(() => validateInspect(mutate(inspected(), field, value), imageId, name, seccomp, imageConfig), undefined, field);
  const normalized = inspected(); normalized.HostConfig.Tmpfs = Object.fromEntries(Object.entries(TMPFS).map(([p, options]) => [p, options.replace('size=512m', 'size=536870912').replace('size=3g', 'size=3221225472').replace('mode=0700', 'mode=700')]));
  assert.equal(validateInspect(normalized, imageId, name, seccomp, imageConfig), containerId);
});
test('compose validates all three service envelopes and rejects mutable or privileged overrides', () => {
  assert.equal(validateCompose(composeConfig(), imageId, seccomp), true);
  for (const service of ['core', 'bootstrap', 'app-install']) {
    for (const [field, value] of [['image', 'mutable:tag'], ['command', ['sh', '-c', 'echo unsafe']], ['entrypoint', ['sh']], ['network_mode', 'host'], ['ipc', 'host'], ['uts', 'host'], ['group_add', ['0']], ['read_only', false], ['cap_drop', []], ['cap_add', ['SYS_ADMIN']], ['privileged', true],
      ['devices', ['/dev/kvm']], ['device_cgroup_rules', ['a *:* rwm']], ['sysctls', { unsafe: 1 }], ['pid', 'host'], ['runtime', 'nvidia'], ['userns_mode', 'host'],
      ['user', '0:0'], ['security_opt', ['seccomp=unconfined']], ['tmpfs', ['/tmp:rw']], ['volumes', [{ type: 'bind', source: '/', target: '/var/lib/bonni' }]],
      ['volumes', [{ type: 'volume', source: 'private', target: '/run/secrets' }]]]) assert.throws(() => validateCompose(mutate(composeConfig(), 'services.' + service + '.' + field, value), imageId, seccomp), service + '.' + field);
    const config = composeConfig(); config.services[service].environment.BONNI_ADDON_DOCKER_PROFILE = 'unconfined'; assert.throws(() => validateCompose(config, imageId, seccomp));
  }
  for (const field of ['NODE_OPTIONS', 'NODE_PATH', 'MASTER_KEY']) {
    const config = composeConfig(); config.services.core.environment[field] = 'SYNTHETIC'; assert.throws(() => validateCompose(config, imageId, seccomp));
  }
  for (const volume of [{ external: true }, { driver: 'nfs' }, { driver_opts: { type: 'none', o: 'bind', device: '/' } }]) {
    const config = composeConfig(); config.volumes.bonni = volume; assert.throws(() => validateCompose(config, imageId, seccomp));
  }
  assert.throws(() => validateCompose(composeConfig(), imageId, seccomp, 'mutable:tag'));
  const reference = 'ghcr.io/bonni-community/bonni-core@' + imageId, config = composeConfig();
  for (const service of Object.values(config.services)) service.image = reference;
  assert.equal(validateCompose(config, imageId, seccomp, reference), true);
});
function declaredStrings(source, name) {
  const match = source.match(new RegExp(`export const ${name} = Object\\.freeze\\(\\[([\\s\\S]*?)\\]`));
  assert.ok(match, name); return [...match[1].matchAll(/'([^']+)'/g)].map(value => value[1]);
}
test('generated policy matches pins, protected bytes, ABI overlays and runtime denial inventories', async () => {
  execFileSync(process.execPath, [path.join(policyRoot, 'generate.mjs'), '--check'], { cwd: root, stdio: 'pipe' });
  for (const file of ['apparmor-abi3.profile', 'apparmor-abi4.profile', 'seccomp-amd64.json']) assert.deepEqual(await readFile(path.join(policyRoot, file)), await readFile(path.join(protectedRoot, 'addon-isolation-policy', file)), file);
  for (const abi of [3, 4]) {
    const overlay = JSON.parse(await readFile(path.join(policyRoot, `compose-abi${abi}.yaml`), 'utf8'));
    for (const service of Object.values(overlay.services)) { assert.equal(service.user, '1000:1000'); assert.equal(service.environment.BONNI_ADDON_DOCKER_PROFILE, PROFILE); assert.deepEqual(service.security_opt, ['apparmor=' + PROFILE, 'seccomp=${BONNI_ADDON_SECCOMP_FILE:?Verified policy path missing}', 'systempaths=unconfined']); }
  }
  const parent = await readFile(path.join(root, 'apps/backend/src/platform/module-manager/external-runtime/parent-policy.ts'), 'utf8');
  assert.deepEqual(declaredStrings(parent, 'REQUIRED_CORE_READ_DENIALS'), REQUIRED_CORE_READ_DENIALS);
  assert.deepEqual(declaredStrings(parent, 'REQUIRED_CORE_WRITE_DENIALS'), REQUIRED_CORE_WRITE_DENIALS);
  const runtime = await readFile(path.join(root, 'apps/backend/src/platform/module-manager/external-runtime/runtime-probe.ts'), 'utf8');
  assert.deepEqual(declaredStrings(runtime, 'ADDON_RUNTIME_PROBE_CHECKS'), CHECKS);
});

const fakeDockerSource = String.raw`#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const dir=process.env.BONNI_TEST_POLICY_ROOT, scenario=process.env.BONNI_TEST_SCENARIO;
const config=JSON.parse(fs.readFileSync(path.join(dir,'fixture.json'),'utf8'));
let args=process.argv.slice(2);
fs.appendFileSync(path.join(dir,'calls.jsonl'),JSON.stringify({args,context:process.env.DOCKER_CONTEXT,host:process.env.DOCKER_HOST})+'\n');
const save=state=>fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify(state));
const load=()=>JSON.parse(fs.readFileSync(path.join(dir,'state.json'),'utf8'));
const output=value=>process.stdout.write(typeof value==='string'?value+'\n':JSON.stringify(value)+'\n');
if(args[0]==='context'){
 if(args[1]==='inspect'&&args[2]==='selected-local')output(config.endpoint);
 else process.exit(91);
}else{
 if(args[0]!=='--host'||args[1]!==config.endpoint||process.env.DOCKER_HOST||process.env.DOCKER_CONTEXT)process.exit(92);
 args=args.slice(2);
 if(args[0]==='image'&&args[1]==='inspect'){
  const format=args[args.indexOf('--format')+1];
  if(format==='{{.Id}}')output(config.imageId);
  else if(format==='{{.Os}}/{{.Architecture}}')output('linux/amd64');
  else if(format==='{{json .Config}}')output(config.imageConfig);
  else process.exit(93);
 }else if(args[0]==='run'){
  const cli=args.slice(args.indexOf('/opt/bonni/core/apps/backend/scripts/deployment/core-x-container/host-policy.mjs')+1);
  const result=spawnSync(process.execPath,[path.join(dir,'protected/host-policy.mjs'),...cli],{input:fs.readFileSync(0),encoding:'utf8'});
  process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');process.exit(result.status??94);
 }else if(args[0]==='compose'){
  const plan=JSON.parse(fs.readFileSync(args[args.indexOf('-f')+1],'utf8'));
  const file=plan.services['addon-probe'].security_opt.find(x=>x.startsWith('seccomp=')).slice(8);
  if(file!==path.join(dir,'seccomp-amd64.json')||JSON.stringify(JSON.parse(fs.readFileSync(file,'utf8')))!==JSON.stringify(config.seccomp))process.exit(97);
  const state=load();state.exists=scenario!=='create-none';state.name=plan.services['addon-probe'].container_name;
  state.plan=plan;state.inspect=structuredClone(config.inspect);state.inspect.Name='/'+state.name;
  state.inspect.Config.Labels[config.label]=state.name;save(state);
  if(scenario==='create-partial'||scenario==='create-none')process.exit(9);
 }else if(args[0]==='container'&&args[1]==='inspect'){
  const state=load();state.inspections++;save(state);
  if(!state.exists||scenario==='inspect-always-fails'||scenario==='inspect-early-fails'&&state.inspections===1)process.exit(1);
  const value=structuredClone(state.inspect);
  if(scenario==='foreign-label'||scenario==='cleanup-foreign'&&state.inspections>=2)value.Config.Labels[config.label]='foreign';
  if(scenario==='foreign-name')value.Name='/foreign';
  if(scenario==='secret-env')value.Config.Env.push('MASTER_KEY=SYNTHETIC');
  if(scenario==='id-race'&&state.inspections>=3){value.Id='e'.repeat(64);value.Config.Labels[config.label]='foreign';}
  if(args[4]==='{{.Id}}')output(value.Id);else output(value);
 }else if(args[0]==='container'&&args[1]==='ls'){
  const state=load();if(state.exists)output(config.containerId);
 }else if(args[0]==='container'&&args[1]==='rm'){
  const state=load();if(args[3]!==config.containerId)process.exit(95);
  state.removeAttempts++;if(scenario!=='cleanup-fails'){state.exists=false;state.removed++;}save(state);
  if(scenario==='cleanup-fails')process.exit(3);
 }else if(args[0]==='start'){
  const state=load();state.started=true;save(state);output(config.receipt);
 }else if(args[0]==='container'&&args[1]==='wait')output('0');
 else process.exit(96);
}
`;
async function shellProbe(scenario) {
  const { mkdir } = await import('node:fs/promises');
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-policy-contract-'));
  try {
    await mkdir(path.join(directory, 'bin')); await mkdir(path.join(directory, 'protected'));
    await mkdir(path.join(directory, 'protected/addon-isolation-policy'));
    const socket = path.join(directory, 'daemon.sock'); await writeFile(socket, 'SYNTHETIC_SOCKET_TYPE');
    let source = await readFile(path.join(policyRoot, 'host-policy.sh'), 'utf8');
    // This executor denies AF_UNIX creation. The private test copy replaces
    // only socket-type observation, alongside /sys fixtures and fake Docker.
    // No production path or endpoint validation receives an escape hatch.
    const socketTypeCheck = '-S "${endpoint#unix://}"';
    assert.ok(source.includes(socketTypeCheck));
    source = source.replace(socketTypeCheck, '-f "${endpoint#unix://}"');
    const kernel = { '/sys/module/apparmor/parameters/enabled': 'Y', '/sys/kernel/security/apparmor/features/mount/mask': 'mount umount pivot_root',
      '/sys/kernel/security/apparmor/features/namespaces/mask': 'userns_create', '/sys/kernel/security/apparmor/profiles': PROFILE + ' (enforce)' };
    for (const [file, value] of Object.entries(kernel)) {
      const target = path.join(directory, 'kernel-' + Object.keys(kernel).indexOf(file));
      source = source.replaceAll(file, target); await writeFile(target, value + '\n');
    }
    await writeFile(path.join(directory, 'host-policy.sh'), source);
    await writeFile(path.join(directory, 'platform.sh'), await readFile(path.join(policyRoot, 'platform.sh')));
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ version: '0.1.24' }));
    for (const file of ['apparmor-abi3.profile', 'apparmor-abi4.profile', 'seccomp-amd64.json']) {
      const bytes = await readFile(path.join(policyRoot, file)); await writeFile(path.join(directory, file), bytes);
      await writeFile(path.join(directory, 'protected/addon-isolation-policy', file), bytes);
    }
    // The signature receipt and AMD64 platform observation are synthetic. The production CLI,
    // parser, protected policy bytes and contract execute without replacement.
    const cli = await readFile(path.join(protectedRoot, 'host-policy.mjs'), 'utf8');
    const importLine = "import { CORE_INTEGRITY_RECEIPT } from '../../../dist/system/integrity/core-integrity-bootstrap.js';";
    assert.ok(cli.includes(importLine));
    await writeFile(path.join(directory, 'protected/host-policy.mjs'), cli.replace(importLine, 'const CORE_INTEGRITY_RECEIPT = ' + JSON.stringify({ version: '0.1.24', root: directory }) + ';').replace('[process.arch]', "['x64']"));
    await writeFile(path.join(directory, 'protected/host-policy-contract.mjs'), await readFile(path.join(protectedRoot, 'host-policy-contract.mjs')));
    if (scenario === 'host-seccomp-tamper') await writeFile(path.join(directory, 'seccomp-amd64.json'), JSON.stringify({ ...seccomp, defaultAction: 'SCMP_ACT_ALLOW' }));
    await writeFile(path.join(directory, 'fixture.json'), JSON.stringify({ endpoint: scenario === 'remote-endpoint' ? 'tcp://unselected.invalid:2375' : 'unix://' + socket, imageId, containerId,
      imageConfig, seccomp, label: PROBE_LABEL, inspect: inspected(), receipt: receipt() }));
    await writeFile(path.join(directory, 'state.json'), JSON.stringify({ exists: false, inspections: 0, removed: 0, removeAttempts: 0, started: false }));
    await writeFile(path.join(directory, 'bin/docker'), fakeDockerSource, { mode: 0o700 });
    await writeFile(path.join(directory, 'bin/uname'), "#!/usr/bin/env bash\nprintf '%s\\n' x86_64\n", { mode: 0o700 });
    const extra = [];
    if (scenario.startsWith('compose-')) {
      const config = composeConfig();
      for (const service of Object.values(config.services)) service.security_opt[2] = 'seccomp=' + path.join(directory, 'seccomp-amd64.json');
      if (scenario === 'compose-wrong-path') config.services.bootstrap.security_opt[2] = 'seccomp=/foreign/seccomp-amd64.json';
      const configPath = path.join(directory, 'compose.json');
      await writeFile(configPath, JSON.stringify(config)); extra.push(configPath);
    }
    let launchedScript=path.join(directory,'host-policy.sh');
    if(scenario==='symlink-project'){
      const alias=path.join(directory,'linked-project');await symlink(directory,alias);
      launchedScript=path.join(alias,'host-policy.sh');
    }
    const result = spawnSync('bash', ['--noprofile', '--norc', launchedScript, 'check', imageId, '4', ...extra], {
      encoding: 'utf8', timeout: 20_000,
      env: { ...process.env, BONNI_CONTAINER_PLATFORM: 'linux/amd64', PATH: path.join(directory, 'bin') + path.delimiter + process.env.PATH,
        TMPDIR: directory, DOCKER_CONTEXT: 'selected-local', DOCKER_HOST: 'tcp://unselected.invalid:2375',
        BONNI_TEST_POLICY_ROOT: directory, BONNI_TEST_SCENARIO: scenario },
    });
    if (result.error) throw result.error;
    const calls = (await readFile(path.join(directory, 'calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    const state = JSON.parse(await readFile(path.join(directory, 'state.json'), 'utf8'));
    return { result, calls, state, seccompFile: path.join(directory, 'seccomp-amd64.json') };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
const shellAvailable = process.platform !== 'win32' && spawnSync('bash', ['-c', 'command -v timeout >/dev/null']).status === 0;
test('complete host-policy shell and protected CLI accept only after exact owned-container removal', { skip: !shellAvailable }, async () => {
  const { result, calls, state, seccompFile } = await shellProbe('success');
  assert.equal(result.status, 0, result.stderr); hostProof(JSON.parse(result.stdout), imageId);
  assert.equal(state.removed, 1); assert.equal(state.exists, false); assert.equal(state.started, true);
  assert.deepEqual(state.plan, probePlan({ imageId, name: state.name, seccomp, abi: 4, seccompFile }));
  for (const call of calls.filter(call => call.args[2] === 'run')) {
    assert.deepEqual(call.args.slice(2), ['run', '--rm', '-i', '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges:true', '--entrypoint', 'node', imageId,
      '/opt/bonni/core/apps/backend/scripts/deployment/core-x-container/host-policy.mjs',
      ...call.args.slice(call.args.indexOf('/opt/bonni/core/apps/backend/scripts/deployment/core-x-container/host-policy.mjs') + 1)]);
    const cli = call.args.slice(call.args.indexOf('/opt/bonni/core/apps/backend/scripts/deployment/core-x-container/host-policy.mjs') + 1);
    if (cli[0] === 'plan') assert.deepEqual(cli, ['plan', '--seccomp-file', seccompFile]);
    else assert.equal(cli.length, 1);
  }
  const creation = calls.find(call => call.args[2] === 'compose');
  assert.ok(creation.args.includes('--no-build')); assert.equal(creation.args[creation.args.indexOf('--pull') + 1], 'never');
  assert.deepEqual(calls[0].args, ['context', 'inspect', 'selected-local', '--format', '{{.Endpoints.docker.Host}}']);
  assert.equal(calls[0].host, undefined); assert.equal(calls[0].context, undefined);
  for (const call of calls.slice(1)) { assert.equal(call.args[0], '--host'); assert.ok(call.args[1].startsWith('unix:///')); assert.equal(call.host, undefined); assert.equal(call.context, undefined); }
  const removal = calls.findIndex(call => call.args[2] === 'container' && call.args[3] === 'rm');
  const receiptCall = calls.findIndex(call => call.args.at(-1) === 'host-proof');
  assert.ok(removal >= 0 && receiptCall > removal);
  assert.equal(calls.some(call => call.args.includes('down') || call.args.includes('prune')), false);
});
for (const [scenario, removed, started] of [['create-partial', 1, false], ['create-none', 0, false], ['inspect-early-fails', 1, false],
  ['inspect-always-fails', 0, false], ['foreign-label', 0, false], ['foreign-name', 0, false], ['cleanup-foreign', 0, true],
  ['cleanup-fails', 0, true], ['secret-env', 1, false], ['id-race', 0, true], ['remote-endpoint', 0, false], ['host-seccomp-tamper', 0, false]]) {
  test(`host-policy ${scenario} cannot emit a receipt or remove a foreign container`, { skip: !shellAvailable }, async () => {
    const { result, calls, state } = await shellProbe(scenario);
    assert.notEqual(result.status, 0, result.stderr); assert.equal(result.stdout, '');
    assert.equal(state.removed, removed); assert.equal(state.started, started);
    assert.equal(calls.some(call => call.args.at(-1) === 'host-proof'), false);
    for (const call of calls.filter(call => call.args[2] === 'container' && call.args[3] === 'rm')) assert.deepEqual(call.args.slice(2), ['container', 'rm', '--force', containerId]);
    if (scenario === 'inspect-always-fails' || scenario.startsWith('foreign') || scenario === 'cleanup-foreign' || scenario === 'id-race' || scenario === 'remote-endpoint') assert.equal(state.removeAttempts, 0);
  });
}


const absolutePolicy = '/reviewed/Bonni Core/addon-isolation/seccomp-amd64.json';
test('optional seccomp file transport preserves old inline callers and pins the explicit normalized absolute path', () => {
  assert.equal(seccompFileOption(absolutePolicy), 'seccomp=' + absolutePolicy);
  for (const abi of [3, 4]) {
    const old = probePlan({ imageId, name, seccomp, abi });
    const file = probePlan({ imageId, name, seccomp, abi, seccompFile: absolutePolicy });
    const expected = copy(old); expected.services['addon-probe'].security_opt[2] = 'seccomp=' + absolutePolicy;
    assert.deepEqual(file, expected);
  }
  for (const invalid of ['', null, 2, {}, '../seccomp-amd64.json', './seccomp-amd64.json', 'seccomp-amd64.json',
    '//reviewed/seccomp-amd64.json', '/reviewed/../seccomp-amd64.json', '/reviewed//seccomp-amd64.json',
    '/reviewed/./seccomp-amd64.json', '/reviewed/seccomp-amd64.json/', '/reviewed/other.json',
    'C:\\reviewed\\seccomp-amd64.json', '/reviewed\\seccomp-amd64.json', '/reviewed\0/seccomp-amd64.json'.replace('\\0', '\0'),
    '/reviewed\n/seccomp-amd64.json'.replace('\\n', '\n'), '/reviewed\r/seccomp-amd64.json'.replace('\\r', '\r'),
    '/' + 'a'.repeat(4096) + '/seccomp-amd64.json']) {
    assert.throws(() => seccompFileOption(invalid), undefined, JSON.stringify(invalid));
    assert.throws(() => probePlan({ imageId, name, seccomp, abi: 4, seccompFile: invalid }));
  }
});
test('compose file transport checks exactly the same core/bootstrap/app-install envelopes and actual inspect content', () => {
  const file = composeConfig();
  for (const service of Object.values(file.services)) service.security_opt[2] = 'seccomp=' + absolutePolicy;
  assert.equal(validateCompose(file, imageId, seccomp, imageId, absolutePolicy), true);
  assert.throws(() => validateCompose(file, imageId, seccomp));
  assert.throws(() => validateCompose(composeConfig(), imageId, seccomp, imageId, absolutePolicy));
  for (const key of ['core', 'bootstrap', 'app-install']) {
    for (const bad of ['seccomp=unconfined', 'seccomp=/elsewhere/seccomp-amd64.json', 'seccomp=' + JSON.stringify(seccomp)]) {
      assert.throws(() => validateCompose(mutate(copy(file), 'services.' + key + '.security_opt',
        ['no-new-privileges:true', 'apparmor=' + PROFILE, bad, 'systempaths=unconfined']), imageId, seccomp, imageId, absolutePolicy));
    }
    assert.throws(() => validateCompose(mutate(copy(file), 'services.' + key + '.privileged', true), imageId, seccomp, imageId, absolutePolicy));
  }
  assert.equal(validateInspect(inspected(), imageId, name, seccomp, imageConfig), containerId);
  assert.throws(() => validateInspect(mutate(inspected(), 'HostConfig.SecurityOpt',
    ['no-new-privileges:true', 'apparmor=' + PROFILE, 'seccomp=' + absolutePolicy]), imageId, name, seccomp, imageConfig));
});
async function isolatedCli(callback) {
  const { mkdir } = await import('node:fs/promises');
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-policy-argv-'));
  try {
    await mkdir(path.join(directory, 'addon-isolation-policy'));
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ version: '0.1.24' }));
    await writeFile(path.join(directory, 'addon-isolation-policy/seccomp-amd64.json'), JSON.stringify(seccomp));
    await writeFile(path.join(directory, 'host-policy-contract.mjs'), await readFile(path.join(protectedRoot, 'host-policy-contract.mjs')));
    const source = await readFile(path.join(protectedRoot, 'host-policy.mjs'), 'utf8');
    const original = "import { CORE_INTEGRITY_RECEIPT } from '../../../dist/system/integrity/core-integrity-bootstrap.js';";
    assert.ok(source.includes(original));
    await writeFile(path.join(directory, 'host-policy.mjs'), source.replace(original, 'const CORE_INTEGRITY_RECEIPT = ' + JSON.stringify({ version: '0.1.24', root: directory }) + ';').replace('[process.arch]', "['x64']"));
    const run = (args, value) => spawnSync(process.execPath, [path.join(directory, 'host-policy.mjs'), ...args], { input: JSON.stringify(value), encoding: 'utf8' });
    await callback(run);
  } finally { await rm(directory, { recursive: true, force: true }); }
}
test('protected CLI accepts the explicit file only for plan/compose and preserves omitted-option calls', async () => {
  await isolatedCli(async run => {
    const plan = { imageId, name, abi: 4 };
    const original = run(['plan'], plan); assert.equal(original.status, 0, original.stderr);
    assert.deepEqual(JSON.parse(original.stdout), probePlan({ ...plan, seccomp }));
    const explicit = run(['plan', '--seccomp-file', absolutePolicy], plan); assert.equal(explicit.status, 0, explicit.stderr);
    assert.deepEqual(JSON.parse(explicit.stdout), probePlan({ ...plan, seccomp, seccompFile: absolutePolicy }));
    const config = composeConfig(); for (const service of Object.values(config.services)) service.security_opt[2] = 'seccomp=' + absolutePolicy;
    const composed = run(['compose', '--seccomp-file', absolutePolicy], { imageId, config });
    assert.equal(composed.status, 0, composed.stderr); assert.deepEqual(JSON.parse(composed.stdout), { valid: true });
    for (const args of [['plan', '--seccomp-file'], ['plan', '--other', absolutePolicy], ['plan', '--seccomp-file', absolutePolicy, 'extra'],
      ['compose', '--seccomp-file', 'relative/seccomp-amd64.json'], ['profile', '--seccomp-file', absolutePolicy],
      ['seccomp-check', '--seccomp-file', absolutePolicy], ['inspect', '--seccomp-file', absolutePolicy], ['host-proof', '--seccomp-file', absolutePolicy]]) {
      const rejected = run(args, plan); assert.notEqual(rejected.status, 0); assert.equal(rejected.stdout, '');
      assert.equal(rejected.stderr.trim(), 'BONNI_ADDON_HOST_POLICY_REJECTED');
    }
  });
});
test('smoke uses one project-local policy directory for compose and signed-envelope validation', async () => {
  const source = await readFile(path.join(root, 'deploy/core-x/smoke.sh'), 'utf8');
  assert.ok(source.includes('cp -R "$source_directory/addon-isolation" "$workspace/addon-isolation"'));
  assert.ok(source.includes('-f "$workspace/addon-isolation/compose-abi$abi.yaml"'));
  assert.ok(source.includes('bash "$workspace/addon-isolation/host-policy.sh" check "$signed_image" "$abi" "$workspace/compose.json"'));
  assert.ok(source.includes('export BONNI_ADDON_SECCOMP_FILE="$(cd -- "$workspace/addon-isolation" && pwd -P)/$BONNI_SECCOMP_BASENAME"'));
  assert.ok(source.includes('"${compose[@]}" --profile maintenance config --format json'));
});


test('complete shell passes the exact host seccomp file to the protected compose and probe validators', { skip: !shellAvailable }, async () => {
  const { result, calls, state, seccompFile } = await shellProbe('compose-valid');
  assert.equal(result.status, 0, result.stderr); hostProof(JSON.parse(result.stdout), imageId);
  assert.equal(state.started, true); assert.equal(state.exists, false); assert.equal(state.removed, 1);
  for (const mode of ['compose', 'plan']) {
    const call = calls.find(call => call.args.includes(mode) && call.args.includes('--seccomp-file'));
    assert.ok(call, mode);
    assert.deepEqual(call.args.slice(-3), [mode, '--seccomp-file', seccompFile]);
  }
});
test('complete shell rejects a compose service with another seccomp file before creating a probe', { skip: !shellAvailable }, async () => {
  const { result, calls, state } = await shellProbe('compose-wrong-path');
  assert.notEqual(result.status, 0); assert.equal(result.stdout, '');
  assert.equal(state.started, false); assert.equal(state.removeAttempts, 0); assert.equal(state.exists, false);
  assert.equal(calls.some(call => call.args[2] === 'compose'), false);
  assert.equal(calls.some(call => call.args.at(-1) === 'host-proof'), false);
});


test('installer inspections bind the bundled absolute seccomp path and include maintenance only for config', async () => {
  for(const name of ['install.sh','install-app.sh']){
    const source=await readFile(path.join(root,'deploy/core-x',name),'utf8');
    const binding='export BONNI_ADDON_SECCOMP_FILE="$(cd -- addon-isolation && pwd -P)/$BONNI_SECCOMP_BASENAME"';
    assert.ok(source.includes(binding));assert.ok(!source.includes('BONNI_ADDON_SECCOMP_FILE:-'));
    assert.ok(source.indexOf(binding)<source.indexOf('"${compose[@]}" --profile maintenance config --format json'));
    assert.equal(source.split('--profile maintenance').length-1,1);
  }
});


test('complete host-policy uses the physical policy path when launched through a project symlink', { skip: !shellAvailable }, async () => {
  const {result,state,seccompFile}=await shellProbe('symlink-project');
  assert.equal(result.status,0,result.stderr);hostProof(JSON.parse(result.stdout),imageId);
  assert.equal(state.plan.services['addon-probe'].security_opt[2],'seccomp='+seccompFile);
  assert.equal(state.started,true);assert.equal(state.removed,1);assert.equal(state.exists,false);
});
