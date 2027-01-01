import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { PROFILE, REQUIRED_CORE_READ_DENIALS, MOUNT_BITS, mountFlags } from './policy-definition.mjs';
const directory = dirname(fileURLToPath(import.meta.url));
const protectedDirectory = resolve(directory, '../../../apps/backend/scripts/deployment/core-x-container/addon-isolation-policy');
const hash = data => createHash('sha256').update(data).digest('hex');
const pins = {
  'moby-seccomp.json': '536529b665dd0972c37bfb569f5d4ac8a53592e7b00752bc39ff063ca9864c74',
  'moby-apparmor.go': '2e9f9780a9b64d4f547f8563399d1147b22d810d973701688b5eb4cb0ec46168',
};
const sources = {};
for (const [file, pin] of Object.entries(pins)) {
  sources[file] = await readFile(resolve(directory, 'upstream', file), 'utf8');
  assert.equal(hash(sources[file]), pin, 'Pinned Moby input changed.');
}
const upstream = JSON.parse(sources['moby-seccomp.json']);
function applicable(rule, architecture) {
  if (rule.includes?.caps?.length) return false;
  if (rule.includes?.arches && !rule.includes.arches.includes(architecture)) return false;
  if (rule.excludes?.arches?.includes(architecture)) return false;
  return true; // Linux>=5.15 includes Moby minKernel4.8 ptrace rule.
}
const forbidden = new Set(['clone', 'clone3', 'unshare', 'mount', 'umount', 'umount2', 'pivot_root',
  'setns', 'mount_setattr', 'open_tree', 'move_mount', 'fsopen', 'fsconfig', 'fsmount', 'fspick']);
function seccompFor(architecture, scmp) {
const syscalls = upstream.syscalls.filter(rule => applicable(rule, architecture)).map(rule => {
  const { includes, excludes, comment, ...copy } = rule;
  return { ...copy, names: copy.names.filter(name => !forbidden.has(name)) };
}).filter(rule => rule.names.length);
const equal = (name, index, value) => ({ names: [name], action: 'SCMP_ACT_ALLOW', args: [{ index, value, op: 'SCMP_CMP_EQ' }] });
syscalls.push({ names: ['clone'], action: 'SCMP_ACT_ALLOW', args: [{ index: 0, value: 2114060288, valueTwo: 0, op: 'SCMP_CMP_MASKED_EQ' }] });
syscalls.push({ names: ['clone3'], action: 'SCMP_ACT_ERRNO', errnoRet: 38 });
// util-linux unshare --user --map-root-user --net, then bwrap private
// mount/user/pid/ipc/uts/cgroup namespaces. No existing namespace entry.
syscalls.push(equal('unshare', 0, 0x50000000), equal('unshare', 0, 0x10000000));
syscalls.push(equal('clone', 0, (17 | 0x00020000 | 0x10000000 | 0x20000000 | 0x08000000 | 0x04000000 | 0x02000000) >>> 0));
for (const flags of mountFlags()) syscalls.push(equal('mount', 3, flags));
syscalls.push(equal('umount2', 1, 2), { names: ['pivot_root'], action: 'SCMP_ACT_ALLOW' });
return JSON.stringify({ defaultAction: upstream.defaultAction, defaultErrnoRet: upstream.defaultErrnoRet,
  architectures: [scmp], syscalls }, null, 2) + '\n';
}
function complement(prefix, exception, { directory = false } = {}) {
  const rules = [];
  for (let i = 0; i < exception.length; i++) {
    rules.push(`  deny ${prefix}${exception.slice(0, i)}[^${exception[i]}/]** w,`);
    if (i > 0) rules.push(`  deny ${prefix}${exception.slice(0, i)} w,`);
  }
  rules.push(`  deny ${prefix}${exception}?** w,`);
  // A directory exception is refined by the next complement. Denying its
  // entire subtree here would override that narrower rule in AppArmor.
  if (!directory) rules.push(`  deny ${prefix}${exception}/** w,`);
  return rules.join('\n');
}
function apparmor(abi) {
  const template = sources['moby-apparmor.go'];
  assert.ok(template.includes('deny mount,'));
  let body = template.slice(template.indexOf('  network,'), template.lastIndexOf('\n}'))
    .replaceAll('{{.Name}}', PROFILE).replaceAll('{{.DaemonProfile}}', 'unconfined');
  const procStart = body.indexOf('  deny @{PROC}/* w,');
  const sysStart = body.indexOf('  deny /sys/[^f]');
  body = body.slice(0, procStart) + `  deny @{PROC}/* w,\n  deny @{PROC}/{[^1-9/],[^1-9/][^0-9/],[^1-9s/][^0-9y/][^0-9s/],[^1-9/][^0-9/][^0-9/][^0-9/]*}/** w,\n`
    + complement('/proc/sys/', 'user', { directory: true }) + '\n' + complement('/proc/sys/user/', 'max_user_namespaces') + '\n'
    + '  # Only the newly created private user namespace can write this sysctl.\n' + body.slice(sysStart);
  const reads = REQUIRED_CORE_READ_DENIALS.map(path => `  deny ${path}{,/**} rwklx,`).join('\n');
  const readonly = ['/proc/bus', '/proc/fs', '/proc/irq', '/sys'].map(path => `  deny ${path}{,/**} wklx,`).join('\n');
  const mountRules = new Set();
  for (const flags of mountFlags()) {
    const options = Object.entries(MOUNT_BITS).filter(([name, bit]) => name !== 'rec' && (flags & bit)).map(([name]) =>
      (flags & MOUNT_BITS.rec) && ['bind', 'private', 'slave'].includes(name) ? 'r' + name : name);
    if (!(flags & 1)) options.unshift('rw');
    mountRules.add(`  mount options=(${options.join(',')}),`);
  }
  return `# Derived from Moby profiles seccomp/v0.2.3; see SOURCE.json.\nabi <abi/${abi}.0>,\n#include <tunables/global>\nprofile ${PROFILE} flags=(attach_disconnected,mediate_deleted) {\n`
    + (abi === 4 ? '  userns,\n  unix,\n' : '') + body + '\n' + reads + '\n' + readonly + '\n'
    + '  deny /sys/devices/system/cpu/cpu*/thermal_throttle{,/**} rwklx,\n' + [...mountRules].join('\n') + '\n  pivot_root,\n}\n';
}
const outputs = { 'seccomp-amd64.json': seccompFor('amd64', 'SCMP_ARCH_X86_64'),
  'seccomp-arm64.json': seccompFor('arm64', 'SCMP_ARCH_AARCH64'),
  'apparmor-abi3.profile': apparmor(3), 'apparmor-abi4.profile': apparmor(4) };
for (const [file, content] of Object.entries(outputs)) for (const root of [directory, protectedDirectory]) {
  const target = resolve(root, file);
  if (process.argv.includes('--check')) assert.equal(await readFile(target, 'utf8'), content, target + ' stale.');
  else await writeFile(target, content);
}
console.log('Pinned add-on container policies ' + (process.argv.includes('--check') ? 'verified.' : 'generated.'));
for (const abi of [3, 4]) {
  const service = { user: '1000:1000', environment: { BONNI_ADDON_DOCKER_PROFILE: PROFILE },
    // The base already supplies no-new-privileges. Older Compose merges the
    // sequence before uniqueness checks, so add only the other three options.
    security_opt: ['apparmor=' + PROFILE,
      'seccomp=${BONNI_ADDON_SECCOMP_FILE:?Verified policy path missing}', 'systempaths=unconfined'] };
  const overlay = JSON.stringify({ services: Object.fromEntries(['core', 'bootstrap', 'app-install'].map(name => [name, service])) }, null, 2) + '\n';
  const target = resolve(directory, `compose-abi${abi}.yaml`);
  if (process.argv.includes('--check')) assert.equal(await readFile(target, 'utf8'), overlay);
  else await writeFile(target, overlay);
}
