import { constants } from 'node:fs';
import { open, readFile, readdir } from 'node:fs/promises';

export const ADDON_DOCKER_PROFILE = 'bonni-core-addons-v1';
// Kept equal to the host profile generator; the policy test compares inventories.
export const REQUIRED_CORE_WRITE_DENIALS = Object.freeze([
  '/proc/sys/kernel/hostname', '/proc/sys/kernel/shmmax', '/proc/sys/kernel/unprivileged_userns_clone',
  '/proc/sys/net/ipv4/ip_forward', '/proc/sys/user/max_user_namespaces', '/proc/sys/user/max_net_namespaces',
  '/proc/sys/user/max_pid_namespaces', '/proc/sys/vm/overcommit_memory', '/proc/sysrq-trigger',
  '/proc/irq/default_smp_affinity', '/proc/fs/leases-enable', '/proc/bus/pci/devices',
  '/sys/kernel/security/apparmor/.load', '/sys/fs/cgroup/cgroup.procs',
]);
export const REQUIRED_CORE_READ_DENIALS = Object.freeze([
  '/proc/acpi', '/proc/asound', '/proc/interrupts', '/proc/kcore', '/proc/keys', '/proc/latency_stats',
  '/proc/timer_list', '/proc/timer_stats', '/proc/sched_debug', '/proc/scsi',
  '/sys/firmware', '/sys/devices/virtual/powercap',
]);
/** Docker masks each existing CPU's thermal counters in addition to its fixed
 * masked-path inventory. Only numeric kernel CPU names become paths. */
export function cpuThermalReadDenials(entries: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(entries.filter(name => /^cpu[0-9]+$/.test(name)))].sort()
    .map(name => `/sys/devices/system/cpu/${name}/thermal_throttle`));
}
function unavailable(): never { throw Object.assign(new Error('MODULE_SANDBOX_UNAVAILABLE'), { code: 'MODULE_SANDBOX_UNAVAILABLE' }); }
/** No arbitrary profile name is accepted or reflected in diagnostics. */
export function assertDockerParentKernelState(status: string, appArmor: string): void {
  const field = (name: string) => status.match(new RegExp(`^${name}:\\s+([^\\n]+)$`, 'm'))?.[1]?.trim();
  for (const name of ['Uid', 'Gid']) if (!/^1000\s+1000\s+1000\s+1000$/.test(field(name) ?? '')) unavailable();
  for (const name of ['CapEff', 'CapBnd', 'CapPrm', 'CapInh', 'CapAmb']) if (!/^0+$/.test(field(name) ?? '')) unavailable();
  if (field('NoNewPrivs') !== '1' || field('Seccomp') !== '2' || appArmor.trim() !== `${ADDON_DOCKER_PROFILE} (enforce)`) unavailable();
}
async function assertOpenDenied(file: string, writing: boolean) {
  let handle;
  try { handle = await open(file, (writing ? constants.O_WRONLY : constants.O_RDONLY) | constants.O_NONBLOCK | constants.O_NOFOLLOW); }
  catch (error) {
    if (['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code))) return;
    return unavailable();
  }
  // Deliberately never read, write, truncate, or execute a system path. Opening
  // alone proves that a required parent denial is absent.
  await handle.close(); unavailable();
}
export async function assertAddonParentPolicy(): Promise<'native' | typeof ADDON_DOCKER_PROFILE> {
  const requested = process.env.BONNI_ADDON_DOCKER_PROFILE;
  if (requested === undefined) return 'native';
  if (requested !== ADDON_DOCKER_PROFILE || process.platform !== 'linux') unavailable();
  let status: string, appArmor: string;
  try { [status, appArmor] = await Promise.all([readFile('/proc/self/status', 'utf8'), readFile('/proc/self/attr/current', 'utf8')]); }
  catch { return unavailable(); }
  assertDockerParentKernelState(status, appArmor);
  for (const file of REQUIRED_CORE_WRITE_DENIALS) await assertOpenDenied(file, true);
  for (const file of REQUIRED_CORE_READ_DENIALS) await assertOpenDenied(file, false);
  let cpuEntries: string[];
  try { cpuEntries = await readdir('/sys/devices/system/cpu'); }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code))) return unavailable();
    cpuEntries = [];
  }
  for (const file of cpuThermalReadDenials(cpuEntries)) await assertOpenDenied(file, false);
  return ADDON_DOCKER_PROFILE;
}
