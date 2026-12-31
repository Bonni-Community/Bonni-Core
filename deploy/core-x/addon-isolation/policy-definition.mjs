export const PROFILE = 'bonni-core-addons-v1';
// Replacements for Docker masked/readonly system paths. Core probes these
// before admitting any external package; keep its lists exactly identical.
export const REQUIRED_CORE_READ_DENIALS = Object.freeze([
  '/proc/acpi', '/proc/asound', '/proc/interrupts', '/proc/kcore', '/proc/keys',
  '/proc/latency_stats', '/proc/timer_list', '/proc/timer_stats', '/proc/sched_debug',
  '/proc/scsi', '/sys/firmware', '/sys/devices/virtual/powercap',
]);
export const REQUIRED_CORE_WRITE_DENIALS = Object.freeze([
  '/proc/sys/kernel/hostname', '/proc/sys/kernel/shmmax', '/proc/sys/kernel/unprivileged_userns_clone',
  '/proc/sys/net/ipv4/ip_forward', '/proc/sys/user/max_user_namespaces',
  '/proc/sys/user/max_net_namespaces', '/proc/sys/user/max_pid_namespaces',
  '/proc/sys/vm/overcommit_memory', '/proc/sysrq-trigger', '/proc/irq/default_smp_affinity',
  '/proc/fs/leases-enable', '/proc/bus/pci/devices',
  '/sys/kernel/security/apparmor/.load', '/sys/fs/cgroup/cgroup.procs',
]);
export const MOUNT_BITS = Object.freeze({ ro: 1, nosuid: 2, nodev: 4, noexec: 8,
  remount: 32, noatime: 1024, nodiratime: 2048, bind: 4096, rec: 16384,
  silent: 32768, private: 262144, slave: 524288, relatime: 2097152 });
// bwrap0.12.0 setup_newroot/main and bind-mount.c bind_mount.
export function mountFlags() {
  const b = MOUNT_BITS;
  const values = new Set([6, 14, 10, b.silent | b.bind,
    b.silent | b.bind | b.rec, (0xc0ed0000 | b.silent | b.bind | b.rec) >>> 0,
    b.silent | b.slave | b.rec, b.silent | b.private | b.rec]);
  const inherited = [b.ro, b.nosuid, b.nodev, b.noexec, b.noatime, b.nodiratime, b.relatime];
  for (let mask = 0; mask < (1 << inherited.length); mask++) {
    let flags = b.silent | b.bind | b.remount | b.nosuid;
    for (let i = 0; i < inherited.length; i++) if (mask & (1 << i)) flags |= inherited[i];
    values.add(flags >>> 0);
  }
  return [...values].sort((a, b_) => a - b_);
}
