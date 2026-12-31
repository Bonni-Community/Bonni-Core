#!/usr/bin/env python3
"""Finite private Verein clone supervisor; actual host fences remain mandatory.

Only the two signed own DB/mutator network namespaces can receive the literal
closed fence. No host/global firewall, ownership, normal-writer stop, container
creation or public-routing change occurs. The original Core verifier precedes
every lease and fence installation; unknown metadata cannot become admission.
"""
import argparse
import base64
import collections
import datetime
import fcntl
import hashlib
import ipaddress
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import time
import threading

BASE = Path('/opt/bonni-core/verein/maintenance/upgrade-20261230')
SUP = BASE / 'supervisor'
RUNTIME = '/opt/bonni/core/apps/backend/scripts/runtime/'
MODES = ('rehearse', 'prepare-seal', 'seal', 'promote', 'recover', 'recover-rehearsal')
PG_IMAGE = 'sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328'
UUID = r'[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}'
# The fixed lifecycle's setgid/setuid(1000) needs these two transition-only bits.
# No network/admin capability is admitted. Actual child isolation remains a
# required clone check before any live adapter can be released.
FILE_CAPS = {'CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'}

_spec = importlib.util.spec_from_file_location('bonni_verein_host_transaction', Path(__file__).with_name('verein_host_transaction.py'))
transaction = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(transaction)

def role_layout(p):
    if p['role'] == 'clone':
        return {'network': 'verein_restore_20261230_r03', 'database': 'verein-restore-db-r03',
                'volume': 'verein_restore_pgdata_20261230_r03', 'root': BASE / 'clone-r03'}
    suffix = p['operationId'][:8]
    return {'network': 'verein_promote_20261230_' + suffix, 'database': 'verein-promote-db-' + suffix,
            'volume': 'verein_promote_pgdata_20261230_' + suffix, 'root': BASE / ('promote-' + suffix)}


def need(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def exact(value, keys, reason='EXACT_SUPERVISOR_PROFILE_REQUIRED'):
    need(isinstance(value, dict) and set(value) == set(keys), reason)


def canonical(value):
    return transaction.canonical(value)


def digest(value):
    return hashlib.sha256(value if isinstance(value, bytes) else canonical(value)).hexdigest()


def sha(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value) is not None


def image(value):
    return isinstance(value, str) and re.fullmatch('sha256:[a-f0-9]{64}', value) is not None


def private_directory(path):
    p = Path(path)
    need(p.is_absolute() and p.resolve() == p, 'PLAIN_PRIVATE_DIRECTORY_REQUIRED')
    s = p.lstat()
    need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and stat.S_IMODE(s.st_mode) == 0o700,
         'ROOT_0700_DIRECTORY_REQUIRED')


def private_ancestors(path):
    for parent in [Path(path)] + list(Path(path).parents):
        s = parent.lstat()
        need(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not s.st_mode & 0o022 and
             parent.resolve() == parent, 'ROOT_CONTROL_ANCESTOR_UNSAFE')


def private_file(path, maximum=1048576):
    p = Path(path)
    need(p.is_absolute() and p.resolve() == p, 'PLAIN_PRIVATE_FILE_REQUIRED')
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == 0 and before.st_nlink == 1 and
             stat.S_IMODE(before.st_mode) == 0o600 and 0 < before.st_size <= maximum,
             'ROOT_0600_REGULAR_FILE_REQUIRED')
        data = bytearray()
        while len(data) <= maximum:
            block = os.read(fd, min(65536, maximum + 1 - len(data)))
            if not block:
                break
            data.extend(block)
        after = os.fstat(fd)
        need(len(data) == before.st_size and
             (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) ==
             (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns),
             'PRIVATE_FILE_CHANGED_DURING_READ')
        return bytes(data)
    finally:
        os.close(fd)


def command(argv, timeout=4, maximum=4194304):
    # No stderr/argv in reports: environment values and operator paths are private.
    try:
        r = subprocess.run(argv, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           timeout=timeout, env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin',
                                                'LC_ALL': 'C', 'HOME': '/root'})
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        raise RuntimeError('HOST_MEASUREMENT_COMMAND_FAILED') from None
    need(len(r.stdout) <= maximum, 'HOST_MEASUREMENT_OUTPUT_LIMIT')
    return r.stdout


def docker(*args, timeout=4, maximum=4194304):
    return command(['docker', '--host', 'unix:///var/run/docker.sock', *args], timeout, maximum)


def inspect(cid):
    values = json.loads(docker('container', 'inspect', cid))
    need(isinstance(values, list) and len(values) == 1, 'ONE_ACTUAL_CONTAINER_REQUIRED')
    return values[0]


def mounts(c, own=True):
    result = []
    for m in c['Mounts']:
        if m['Type'] == 'tmpfs':
            continue  # private tmpfs options are bound by security(), no host alias
        source = Path(m['Source'])
        need(source.is_absolute(), 'ABSOLUTE_MOUNT_SOURCE_REQUIRED')
        if own:
            need(source.resolve() == source, 'PLAIN_MOUNT_SOURCE_REQUIRED')
        else:
            source = source.resolve()
        s = source.lstat()
        if own:
            need(m['Type'] in ('bind', 'volume') and (stat.S_ISDIR(s.st_mode) or stat.S_ISREG(s.st_mode)),
                 'NO_SOCKET_DEVICE_OR_FIFO_MOUNT')
        result.append({'type': m['Type'], 'name': m.get('Name'), 'source': str(source),
                       'destination': m['Destination'], 'rw': m['RW'],
                       'propagation': m.get('Propagation', ''), 'device': s.st_dev, 'inode': s.st_ino})
    return sorted(result, key=lambda m: m['destination'])


def security(c):
    h, config = c['HostConfig'], c['Config']
    return {'user': config.get('User'), 'entrypoint': config.get('Entrypoint'), 'cmd': config.get('Cmd'),
            'environmentSha256': digest(sorted(config.get('Env') or [])),
            'workingDir': config.get('WorkingDir'), 'privileged': h.get('Privileged'),
            'readonlyRootfs': h.get('ReadonlyRootfs'), 'capAdd': sorted(h.get('CapAdd') or []),
            'capDrop': sorted(h.get('CapDrop') or []), 'securityOpt': sorted(h.get('SecurityOpt') or []),
            **{k: h.get(k) for k in ('RestartPolicy', 'NetworkMode', 'PidMode', 'IpcMode', 'UsernsMode',
                                    'CgroupnsMode', 'Memory', 'MemorySwap', 'NanoCpus', 'CpuPeriod',
                                    'CpuQuota', 'PidsLimit', 'ShmSize', 'OomKillDisable', 'Ulimits')},
            **{k: h.get(k) or [] for k in ('Devices', 'DeviceRequests', 'Binds', 'VolumesFrom')},
            **{k: h.get(k) or {} for k in ('PortBindings', 'Sysctls', 'Tmpfs')},
            **{k: sorted(h.get(k) or []) for k in ('ExtraHosts', 'MaskedPaths', 'ReadonlyPaths')}}


def container_environment(c, role):
    values = {}
    for row in c['Config'].get('Env') or []:
        need(isinstance(row, str) and '=' in row, 'EXACT_CONTAINER_ENVIRONMENT_REQUIRED')
        name, value = row.split('=', 1)
        need(re.fullmatch('[A-Z_][A-Z0-9_]*', name) and name not in values,
             'DUPLICATE_OR_NONSTANDARD_ENVIRONMENT_DENIED')
        values[name] = value
    forbidden = {'NODE_OPTIONS', 'NODE_PATH', 'NODE_REPL_EXTERNAL_MODULE', 'BASH_ENV', 'ENV',
                 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'LD_AUDIT', 'GCONV_PATH', 'GLIBC_TUNABLES',
                 'PYTHONPATH', 'PYTHONHOME', 'OPENSSL_CONF', 'OPENSSL_ENGINES', 'OPENSSL_MODULES'}
    need(not forbidden.intersection(values) and not any(name.startswith(('LD_', 'DYLD_')) for name in values),
         'PRELOAD_LOADER_OR_DEBUGGER_ENVIRONMENT_DENIED')
    if role == 'target':
        allowed = {'PATH', 'NODE_VERSION', 'YARN_VERSION', 'NODE_ENV', 'BONNI_X_HOST', 'BONNI_X_PORT',
                   'PORT', 'SYSTEM_SERVER_BIND', 'SYSTEM_VERSION', 'LOCAL_AUTH_BIND', 'LOCAL_AUTH_PORT',
                   'BONNI_PROGRAM_ROOT', 'BONNI_PROJECT_ROOT', 'BONNI_PRODUCT_ROOT', 'BONNI_STORAGE_ROOT',
                   'BONNI_RUNTIME_STATE_ROOT', 'BONNI_LOG_ROOT', 'BONNI_MODULE_PACKAGE_ROOT',
                   'BONNI_MODULE_IMAGE_ROOT', 'BONNI_RUN_INSTALL_ROOT', 'BONNI_LICENSE_ROOT',
                   'BONNI_CORE_LICENSE_SEED_ROOT', 'BONNI_CORE_IMAGE_VERSION', 'HOME', 'XDG_CACHE_HOME'}
        need(set(values).issubset(allowed), 'ONLY_FIXED_IMAGE_ENV_NO_MANAGER_CAPTURE_BRIDGE_OR_SECRET_ENV')
        original = json.loads(docker('image', 'inspect', c['Image']))[0]['Config'].get('Env') or []
        need(sorted(c['Config'].get('Env') or []) == sorted(original), 'NO_CONTAINER_ENVIRONMENT_OVERRIDE_ALLOWED')
        need(values.get('PATH') == '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' and
             values.get('NODE_ENV') == 'production', 'FIXED_PRODUCTION_LOADER_PATH_REQUIRED')
    return digest(sorted(c['Config'].get('Env') or []))


def own_container(c, role, p):
    b, h = p[role], c['HostConfig']
    container_environment(c, role)
    need(c['Id'] == b['containerId'] and c['Image'] == b['imageId'] and
         (c['Config'].get('Labels') or {}).get('org.bonni.environment') == 'verein',
         'ACTUAL_OWN_CONTAINER_IMAGE_BINDING_REQUIRED')
    name = c['Name'].removeprefix('/')
    need((role == 'target' and re.fullmatch('verein-transition-[a-z0-9-]{1,48}', name)) or
         (role == 'database' and name == role_layout(p)['database']), 'OWN_CLONE_ROLE_NAME_REQUIRED')
    need(c['State']['Running'] and not c['State']['OOMKilled'] and not c['State']['Paused'] and
         c['RestartCount'] == 0, 'RUNNING_NONRESTARTED_OWN_CLONE_REQUIRED')
    need(h.get('Privileged') is False and h.get('ReadonlyRootfs') is True and
         set(h.get('CapDrop') or []) == {'ALL'} and h.get('PortBindings') in (None, {}) and
         not h.get('PublishAllPorts') and h.get('RestartPolicy', {}).get('Name') in ('no', '') and
         not h.get('Devices') and not h.get('DeviceRequests') and not h.get('VolumesFrom') and
         h.get('PidMode') in ('', None) and h.get('IpcMode') == 'private' and
         h.get('UsernsMode') in ('', None) and h.get('CgroupnsMode') == 'private' and
         'no-new-privileges:true' in (h.get('SecurityOpt') or []) and
         not any(x in ('apparmor=unconfined', 'seccomp=unconfined') for x in h.get('SecurityOpt') or []),
         'ORIGINAL_BOUNDED_CONTAINER_ISOLATION_REQUIRED')
    need(set(c['NetworkSettings']['Networks']) == {p['network']['name']} and
         all(not x for x in (c['NetworkSettings'].get('Ports') or {}).values()),
         'EXCLUSIVE_PRIVATE_NETWORK_WITHOUT_PORTS_REQUIRED')
    if role == 'target':
        need(c['Config'].get('User') == '0:0' and set(h.get('CapAdd') or []) == FILE_CAPS and
             c['Config'].get('Entrypoint') == ['node', RUNTIME + 'verein-transition-hold.mjs'] and
             c['Config'].get('Cmd') == [('rehearse' if p['role'] == 'clone' else 'promote'), p['operationId']], 'FIXED_PROTECTED_ROOT_HOLDER_REQUIRED')
    else:
        need(c['Image'] == PG_IMAGE and re.fullmatch('[1-9][0-9]*:[1-9][0-9]*', c['Config'].get('User', '')) and
             not h.get('CapAdd'), 'ORIGINAL_NONROOT_PG18_CLONE_REQUIRED')
    need(digest(security(c)) == b['securitySha256'], 'CONTAINER_SECURITY_PROFILE_CHANGED')
    observed = mounts(c)
    need(digest(observed) == b['mountsSha256'], 'CONTAINER_MOUNT_PROFILE_CHANGED')
    if role == 'target':
        allowed_roots = (BASE, Path('/var/lib/bonni-core/verein/private'), Path('/opt/bonni-core/verein/code'))
        need(all(m['type'] == 'bind' and any(Path(m['source']).is_relative_to(root) for root in allowed_roots)
                 for m in observed), 'TARGET_HOST_MOUNT_OUTSIDE_EXACT_OWN_VEREIN_SCOPE')
    return observed


def process_identity(c):
    pid = c['State']['Pid']
    need(isinstance(pid, int) and pid > 1, 'ACTUAL_CONTAINER_INIT_PID_REQUIRED')
    root = Path('/proc') / str(pid)
    fields = (root / 'stat').read_text().rsplit(')', 1)[1].split()
    cg = (root / 'cgroup').read_text().strip()
    need(c['Id'] in cg and (root / 'uid_map').read_text().split() == ['0', '0', '4294967295'],
         'ROOTFUL_ACTUAL_CONTAINER_CGROUP_REQUIRED')
    result = {'pid': pid, 'startTicks': fields[19], 'cgroup': cg}
    for ns, name in (('net', 'net'), ('user', 'user'), ('mnt', 'mount'), ('pid', 'pid'), ('cgroup', 'cgroup')):
        s = (root / 'ns' / ns).stat()
        result[name + 'Namespace'] = {'device': s.st_dev, 'inode': s.st_ino}
    host = Path('/proc/1/ns/user').stat()
    need(result['userNamespace'] == {'device': host.st_dev, 'inode': host.st_ino}, 'UNEXPECTED_USER_NAMESPACE')
    status = (root / 'status').read_text()
    fields = dict(re.findall(r'^(CapEff|CapPrm|CapBnd|NoNewPrivs|Seccomp):\s+(\S+)$', status, re.M))
    expected_caps = 0xcb if c['Config']['User'] == '0:0' else 0
    need(all(int(fields[k], 16) == expected_caps for k in ('CapEff', 'CapPrm', 'CapBnd')) and
         fields.get('NoNewPrivs') == '1' and fields.get('Seccomp') == '2', 'ACTUAL_KERNEL_CAPABILITY_BOUNDARY_REQUIRED')
    result['kernelSecurity'] = fields
    need('\n' not in cg and cg.startswith('0::/'), 'CGROUP_V2_MEASUREMENT_REQUIRED')
    group = Path('/sys/fs/cgroup') / cg[3:].lstrip('/')
    memory = int((group / 'memory.max').read_text().strip())
    swap = (group / 'memory.swap.max').read_text().strip()
    cpu = (group / 'cpu.max').read_text().split()
    pids = int((group / 'pids.max').read_text().strip())
    h = c['HostConfig']
    need(33554432 <= memory <= 402653184 and memory == h['Memory'] and swap == '0' and
         h['MemorySwap'] == memory and len(cpu) == 2 and cpu[0] != 'max' and
         0 < int(cpu[0]) / int(cpu[1]) <= 0.75 and 1 <= pids <= 256 and pids == h['PidsLimit'],
         'ACTUAL_KERNEL_RESOURCE_LIMITS_REQUIRED')
    result['limits'] = {'memoryMax': memory, 'swapMax': 0, 'cpuMax': cpu, 'pidsMax': pids}
    return result


def namespace_json(pid, tool, *args):
    fd = os.open('/proc/' + str(pid) + '/ns/net', os.O_RDONLY | os.O_CLOEXEC)
    try:
        r = subprocess.run(['nsenter', '--net=/proc/self/fd/' + str(fd), '--', tool, *args],
                           pass_fds=(fd,), stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True, timeout=3,
                           env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'})
        need(len(r.stdout) <= 1048576, 'NAMESPACE_READBACK_LIMIT')
        return json.loads(r.stdout)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        raise RuntimeError('ACTUAL_NAMESPACE_KERNEL_READBACK_REQUIRED') from None
    finally:
        os.close(fd)


def nft_projection(value):
    exact(value, ['nftables'], 'NFT_JSON_FORMAT_REQUIRED')
    need(isinstance(value['nftables'], list) and value['nftables'], 'ACTUAL_NFT_RULES_REQUIRED')
    result = []
    for entry in value['nftables']:
        need(isinstance(entry, dict) and len(entry) == 1, 'NFT_ENTRY_FORMAT_REQUIRED')
        kind, data = next(iter(entry.items()))
        if kind == 'metainfo':
            continue
        need(kind in ('table', 'chain', 'rule'), 'NFT_SETS_MAPS_FLOWTABLES_NOT_ADMITTED')
        data = dict(data)
        for field in ('handle', 'index', 'position', 'comment'):
            data.pop(field, None)
        need(data.get('family') == 'inet' and
             (data.get('name') if kind == 'table' else data.get('table')) == 'bonni_verein_transition',
             'ONLY_EXACT_PRIVATE_NAMESPACE_NFT_TABLE_ALLOWED')
        if kind == 'rule':
            for expression in data.get('expr') or []:
                m = expression.get('match')
                if not isinstance(m, dict) or m.get('left') != {'ct': {'key': 'state'}}:
                    continue
                right = m.get('right')
                if m.get('op') == 'in' and isinstance(right, (str, list)):
                    states = [right] if isinstance(right, str) else right
                elif m.get('op') == '==' and isinstance(right, dict) and set(right) == {'set'}:
                    states = right['set']
                else:
                    continue
                need(isinstance(states, list) and states and all(isinstance(s, str) for s in states),
                     'EXACT_CT_STATE_FORMAT_REQUIRED')
                states = sorted(states)
                m.update(op='==', right=states[0] if len(states) == 1 else {'set': states})
        result.append({kind: data})
    return result


def match(left, right):
    return {'match': {'op': '==', 'left': left, 'right': right}}


def payload(protocol, field):
    return {'payload': {'protocol': protocol, 'field': field}}


def enforce_nft_shape(rules, own_ip, peer_ip, database):
    """Only literal loopback and this directed TCP5432 pair can accept."""
    tables, chains, bodies = [], {}, collections.defaultdict(list)
    for entry in rules:
        kind, data = next(iter(entry.items()))
        if kind == 'table':
            tables.append(data)
        elif kind == 'chain':
            need(data.get('name') not in chains, 'DUPLICATE_NFT_CHAIN')
            chains[data['name']] = data
        else:
            need(data.get('chain') in ('input', 'output', 'dns_guard'), 'NO_FORWARD_ACCEPT_RULE_ALLOWED')
            exact(data, ['family', 'table', 'chain', 'expr'], 'NFT_RULE_FIELDS_DENIED')
            bodies[data['chain']].append(data['expr'])
    need(tables == [{'family': 'inet', 'name': 'bonni_verein_transition'}] and
         set(chains) == {'input', 'output', 'forward', 'dns_guard'}, 'EXACT_CLOSED_NFT_CHAINS_REQUIRED')
    for name, chain in chains.items():
        expected_chain = {'family': 'inet', 'table': 'bonni_verein_transition', 'name': name,
                          'type': 'filter', 'hook': name, 'prio': 0, 'policy': 'drop'}
        if name == 'dns_guard':
            expected_chain.update(hook='output', prio=-300, policy='accept')
        need(chain == expected_chain, 'DROP_POLICY_AND_PRE_DNAT_GUARD_HOOK_REQUIRED')
    need(bodies['dns_guard'] == [
        [match(payload('ip', 'daddr'), '127.0.0.11'), {'drop': None}],
        [match(payload('tcp', 'dport'), 53), {'drop': None}],
        [match(payload('udp', 'dport'), 53), {'drop': None}]], 'EXPLICIT_PRE_DNAT_DOCKER_DNS_DROP_REQUIRED')
    for direction, iface in (('input', 'iifname'), ('output', 'oifname')):
        expected = []
        for protocol, localhost in (('ip', '127.0.0.1'), ('ip6', '::1')):
            expected.append([match({'meta': {'key': iface}}, 'lo'),
                             match(payload(protocol, 'saddr'), localhost),
                             match(payload(protocol, 'daddr'), localhost), {'accept': None}])
        source, destination = (peer_ip, own_ip) if direction == 'input' else (own_ip, peer_ip)
        to_database = (direction == 'input') == database
        states = {'set': ['established', 'new']} if to_database else 'established'
        expected.append([match(payload('ip', 'saddr'), source), match(payload('ip', 'daddr'), destination),
                         match(payload('tcp', 'dport' if to_database else 'sport'), 5432),
                         match({'ct': {'key': 'state'}}, states), {'accept': None}])
        need(bodies[direction] == expected, 'EXACT_LOOPBACK_AND_PRIVATE_PG_NFT_MATRIX_REQUIRED')


def namespace_projection(c, identity, network, database):
    actual = c['NetworkSettings']['Networks'][network['name']]
    own = actual['IPAddress']
    peer = network['targetIp'] if database else network['databaseIp']
    need(own == (network['databaseIp'] if database else network['targetIp']) and
         actual['NetworkID'] == network['id'], 'ACTUAL_FIXED_PRIVATE_IP_REQUIRED')
    rules = nft_projection(namespace_json(identity['pid'], 'nft', '-j', '-n', '-y', 'list', 'ruleset'))
    enforce_nft_shape(rules, own, peer, database)
    addresses = namespace_json(identity['pid'], 'ip', '-j', 'address', 'show')
    projected = []
    for row in addresses:
        projected.append({k: row.get(k) for k in ('ifname', 'master', 'address', 'broadcast', 'mtu')})
        projected[-1]['addresses'] = [{k: a.get(k) for k in ('family', 'local', 'prefixlen', 'scope', 'label')}
                                      for a in row.get('addr_info', [])]
    routes = {family: namespace_json(identity['pid'], 'ip', '-j', flag, 'route', 'show', 'table', 'all')
              for family, flag in (('ipv4', '-4'), ('ipv6', '-6'))}
    result = {'nftSha256': digest(rules), 'addressesSha256': digest(projected), 'routesSha256': digest(routes)}
    prefix = 'database' if database else 'target'
    for key, actual in result.items():
        need(actual == network[prefix + key[0].upper() + key[1:]], 'NAMESPACE_FENCE_PROFILE_CHANGED')
    return result


def overlap(a, b):
    return a == b or a.is_relative_to(b) or b.is_relative_to(a)


def file_roots(p, target_mounts):
    roots, inodes, names = [], {}, collections.Counter()
    for row in p['roots']:
        exact(row, ['path', 'device', 'inode', 'uid', 'gid', 'mode', 'xattrsSha256'])
        path = Path(row['path'])
        need(path.is_absolute() and path.resolve() == path and path.is_relative_to(role_layout(p)['root']) and
             path != role_layout(p)['root'], 'ONLY_REVIEWED_PRIVATE_CLONE_ROOTS_ALLOWED')
        s = path.lstat()
        need(stat.S_ISDIR(s.st_mode) and (s.st_dev, s.st_ino, s.st_uid, s.st_gid, stat.S_IMODE(s.st_mode)) ==
             (row['device'], row['inode'], row['uid'], row['gid'], row['mode']),
             'ACTUAL_PRESERVED_BIND_ROOT_METADATA_REQUIRED')
        attrs_sha = digest({name: base64.b64encode(os.getxattr(path, name)).decode('ascii')
                            for name in sorted(os.listxattr(path))})
        need(sha(row['xattrsSha256']) and attrs_sha == row['xattrsSha256'], 'BIND_ROOT_XATTR_PROFILE_CHANGED')
        roots.append({'path': str(path), 'device': s.st_dev, 'inode': s.st_ino,
                      'uid': s.st_uid, 'gid': s.st_gid, 'mode': stat.S_IMODE(s.st_mode), 'xattrsSha256': attrs_sha})
        for directory, dirs, files in os.walk(path, followlinks=False):
            for name in ['.'] + dirs + files:
                current = Path(directory) if name == '.' else Path(directory) / name
                state = current.lstat()
                need(state.st_dev == s.st_dev, 'UNREVIEWED_NESTED_FILESYSTEM')
                if stat.S_ISLNK(state.st_mode):
                    need(current.resolve().is_relative_to(path), 'COHORT_SYMLINK_ESCAPES_PRIVATE_ROOT')
                else:
                    need(stat.S_ISDIR(state.st_mode) or stat.S_ISREG(state.st_mode), 'COHORT_SPECIAL_FILE_DENIED')
                    key = (state.st_dev, state.st_ino)
                    inodes[key] = (state.st_mode, state.st_nlink)
                    if stat.S_ISREG(state.st_mode):
                        names[key] += 1
                need(len(inodes) <= 250000, 'FILE_FENCE_INODE_BUDGET_EXCEEDED')
    paths = [Path(row['path']) for row in roots]
    need(not any(overlap(a, b) for i, a in enumerate(paths) for b in paths[i + 1:]),
         'NONOVERLAPPING_COMPLETE_CLONE_ROOTS_REQUIRED')
    for key, (mode, links) in inodes.items():
        if stat.S_ISREG(mode):
            need(names[key] == links, 'COHORT_HARDLINK_ALIAS_OUTSIDE_CAPTURED_ROOTS')
    for m in target_mounts:
        if m['rw']:
            need(any(Path(m['source']).is_relative_to(root) for root in paths), 'RW_MOUNT_OUTSIDE_REVIEWED_FILE_FENCE')
    rw_sources = {Path(m['source']) for m in target_mounts if m['rw']}
    top_sources = {path for path in rw_sources if not any(path != other and path.is_relative_to(other) for other in rw_sources)}
    need(set(paths) == top_sources,
         'EXACT_COMPLETE_RW_FILE_ROOTS_REQUIRED')
    return roots, inodes


def external_process_aliases(inodes, permitted):
    for proc in Path('/proc').iterdir():
        if not proc.name.isdecimal() or int(proc.name) == os.getpid():
            continue
        try:
            cg = (proc / 'cgroup').read_text()
            if any(cid in cg for cid in permitted):
                continue
            for name in ('cwd', 'root'):
                try:
                    s = (proc / name).stat()
                except FileNotFoundError:
                    continue  # kernel thread, zombie or vanished process
                need((s.st_dev, s.st_ino) not in inodes, 'EXTERNAL_PROCESS_DIRECTORY_ALIAS')
            for fd in (proc / 'fd').iterdir():
                try:
                    s = fd.stat()
                except FileNotFoundError:
                    continue  # this descriptor closed; still inspect the others
                if (s.st_dev, s.st_ino) not in inodes:
                    continue
                # Even a read-only/O_PATH descriptor can act as a retained path
                # below a newly Root0700 ancestor and be reopened via procfs.
                need(False, 'EXTERNAL_PROCESS_RETAINED_COHORT_FD')
            for line in (proc / 'maps').read_text().splitlines():
                fields = line.split(None, 5)
                if len(fields) >= 5:
                    device = fields[3].split(':')
                    key = (os.makedev(int(device[0], 16), int(device[1], 16)), int(fields[4]))
                    need(key not in inodes, 'EXTERNAL_PROCESS_RETAINED_COHORT_MAP')
        except (FileNotFoundError, ProcessLookupError):
            need(not proc.exists(), 'LIVE_HOST_PROCESS_ALIAS_MEASUREMENT_INCOMPLETE')
        except PermissionError:
            raise RuntimeError('COMPLETE_HOST_PROCESS_ALIAS_MEASUREMENT_REQUIRED') from None


def validate_profile(p, operation):
    exact(p, ['schema', 'environment', 'operationId', 'role', 'target', 'database', 'network',
              'writers', 'roots', 'anchors', 'host', 'maximumSeconds'])
    need(p['schema'] == 'bonni.verein-private-supervisor-profile/v1' and
         p['environment'] == 'verein' and p['operationId'] == operation and p['role'] in ('clone', 'live'),
         'SUPERVISOR_PROFILE_IDENTITY_REQUIRED')
    need(type(p['maximumSeconds']) is int and 30 <= p['maximumSeconds'] <= 840,
         'FINITE_SUPERVISOR_DEADLINE_REQUIRED')
    for role in ('target', 'database'):
        exact(p[role], ['containerId', 'imageId', 'securitySha256', 'mountsSha256'] +
              (['clusterId'] if role == 'database' else []) + ['processIdentity'])
        need(sha(p[role]['containerId']) and image(p[role]['imageId']) and
             sha(p[role]['securitySha256']) and sha(p[role]['mountsSha256']), 'ACTUAL_CONTAINER_PROFILE_REQUIRED')
        need(isinstance(p[role]['processIdentity'], dict) and p[role]['processIdentity'].get('startTicks')
             and all(p[role]['processIdentity'].get(ns) for ns in
                     ('netNamespace', 'userNamespace', 'mountNamespace', 'pidNamespace', 'cgroupNamespace')),
             'SIGNED_ACTUAL_PROCESS_NAMESPACE_IDENTITY_REQUIRED')
    need(p['target']['containerId'] != p['database']['containerId'] and p['database']['imageId'] == PG_IMAGE and
         isinstance(p['database']['clusterId'], str) and re.fullmatch('[1-9][0-9]{0,23}', p['database']['clusterId']),
         'OWN_PG18_CLUSTER_BINDING_REQUIRED')
    exact(p['network'], ['id', 'name', 'targetIp', 'databaseIp', 'dockerNetworkSha256'] + [
          prefix + suffix for prefix in ('target', 'database')
          for suffix in ('NftSha256', 'AddressesSha256', 'RoutesSha256')])
    need(sha(p['network']['id']) and p['network']['name'] == role_layout(p)['network'] and
         p['network']['targetIp'] != p['network']['databaseIp'], 'EXACT_PRIVATE_R03_NETWORK_REQUIRED')
    for key, value in p['network'].items():
        if key.endswith('Sha256'):
            need(sha(value), 'ACTUAL_NAMESPACE_READBACK_DIGEST_REQUIRED')
    for key in ('targetIp', 'databaseIp'):
        addr = ipaddress.ip_address(p['network'][key])
        need(addr.version == 4 and addr.is_private and not addr.is_loopback and not addr.is_link_local,
             'FIXED_PRIVATE_IPV4_REQUIRED')
    exact(p['host'], ['bootId', 'kernelRelease', 'dockerId', 'managementBoundary'])
    need(isinstance(p['host']['bootId'], str) and re.fullmatch(r'[a-f0-9-]{36}', p['host']['bootId']) and
         isinstance(p['host']['kernelRelease'], str) and p['host']['kernelRelease'] and
         isinstance(p['host']['dockerId'], str) and p['host']['dockerId'] and
         p['host']['managementBoundary'] == ('private-clone-no-management-transport/v1' if p['role'] == 'clone'
                                                   else 'unpaired-verein-private-promotion/v1'),
         'ACTUAL_HOST_AND_PRIVATE_CLONE_BOUNDARY_REQUIRED')
    need(isinstance(p['writers'], list) and 1 <= len(p['writers']) <= 32 and
         isinstance(p['roots'], list) and 1 <= len(p['roots']) <= 32,
         'NONEMPTY_WRITER_AND_FILE_PROFILE_REQUIRED')
    need(isinstance(p['anchors'], list) and len(p['anchors']) == 2, 'EXACT_TWO_HOST_ONLY_CLONE_ANCHORS_REQUIRED')
    for anchor in p['anchors']:
        exact(anchor, ['path', 'device', 'inode'])
        need(isinstance(anchor['path'], str) and Path(anchor['path']).is_absolute() and
             type(anchor['device']) is int and anchor['device'] > 0 and
             type(anchor['inode']) is int and anchor['inode'] > 0, 'ACTUAL_ANCHOR_IDENTITIES_REQUIRED')
    seen = {p['target']['containerId'], p['database']['containerId']}
    for w in p['writers']:
        exact(w, ['containerId', 'imageId', 'securitySha256', 'mountsSha256'])
        need(sha(w['containerId']) and w['containerId'] not in seen and image(w['imageId']) and
             sha(w['securitySha256']) and sha(w['mountsSha256']), 'EXACT_OWN_WRITER_COHORT_REQUIRED')
        seen.add(w['containerId'])


def measure(p, mode, intent_sha, profile_sha, tool_sha):
    started = time.monotonic()
    info = json.loads(docker('info', '--format', '{{json .}}'))
    need(info.get('OSType') == 'linux' and not any('rootless' in x or 'userns' in x for x in
         info.get('SecurityOptions') or []) and info.get('ID') == p['host']['dockerId'],
         'BOUND_LOCAL_ROOTFUL_DOCKER_REQUIRED')
    need(Path('/proc/sys/kernel/random/boot_id').read_text().strip() == p['host']['bootId'] and
         os.uname().release == p['host']['kernelRelease'], 'HOST_BOOT_OR_KERNEL_CHANGED')
    target, db = inspect(p['target']['containerId']), inspect(p['database']['containerId'])
    tm, dm = own_container(target, 'target', p), own_container(db, 'database', p)
    identities = {role: process_identity(c) for role, c in (('target', target), ('database', db))}
    need(all(identities[role] == p[role]['processIdentity'] for role in ('target', 'database')),
         'SIGNED_PROCESS_START_CGROUP_OR_NAMESPACE_CHANGED')
    need(identities['target']['netNamespace'] != identities['database']['netNamespace'],
         'SEPARATE_OWN_CONTAINER_NETWORK_NAMESPACES_REQUIRED')
    network = json.loads(docker('network', 'inspect', p['network']['id']))[0]
    need(network['Id'] == p['network']['id'] and network['Name'] == p['network']['name'] and
         network['Internal'] is True and network['Driver'] == 'bridge' and not network.get('EnableIPv6') and
         set(network.get('Containers') or {}) == {target['Id'], db['Id']}, 'EXCLUSIVE_INTERNAL_TWO_PEER_CLONE_REQUIRED')
    net = {k: network.get(k) for k in ('Id', 'Name', 'Driver', 'Internal', 'EnableIPv4',
                                     'EnableIPv6', 'IPAM', 'Options', 'Scope')}
    need(digest(net) == p['network']['dockerNetworkSha256'], 'DOCKER_NETWORK_PROFILE_CHANGED')
    namespaces = {role: namespace_projection(c, identities[role], p['network'], role == 'database')
                  for role, c in (('target', target), ('database', db))}
    writers = []
    for b in p['writers']:
        c = inspect(b['containerId'])
        need(c['Image'] == b['imageId'] and not c['State']['Running'] and not c['State']['Paused'] and
             c['State']['Status'] in ('exited', 'created') and
             c['HostConfig'].get('RestartPolicy', {}).get('Name') in ('no', '') and
             ((c['Config'].get('Labels') or {}).get('org.bonni.environment') == 'verein'
              or (c['Config'].get('Labels') or {}).get('com.docker.compose.project') == 'verein') and
             (c['Name'].removeprefix('/') in ('verein', 'verein-db')
              or re.fullmatch('verein-[a-z0-9-]{1,64}', c['Name'].removeprefix('/'))) and
             digest(security(c)) == b['securitySha256'] and digest(mounts(c)) == b['mountsSha256'],
             'ACTUAL_STOPPED_BOUND_OWN_WRITER_REQUIRED')
        writers.append(b)
    roots, inodes = file_roots(p, tm)
    job_mount = [m for m in tm if m['destination'] == '/run/bonni-transition-supervisor/jobs']
    input_mount = [m for m in tm if m['destination'] == '/run/bonni-transition']
    parent_mount = [m for m in tm if m['destination'] == '/run/bonni-transition-supervisor']
    private_directory(SUP / 'container-root')
    private_directory(SUP / 'container-root' / 'jobs')
    need({x.name for x in (SUP / 'container-root').iterdir()} == {'jobs'} and
         not any((SUP / 'container-root' / 'jobs').iterdir()), 'EMPTY_PRIVATE_READONLY_PARENT_VIEW_REQUIRED')
    need(len(job_mount) == len(input_mount) == len(parent_mount) == 1 and
         not job_mount[0]['rw'] and not input_mount[0]['rw'] and not parent_mount[0]['rw'] and
         job_mount[0]['source'] == str(SUP / 'jobs') and
         input_mount[0]['source'] == str(SUP / 'inputs' / p['operationId']) and
         parent_mount[0]['source'] == str(SUP / 'container-root'),
         'INDEPENDENT_ROOT_PRIVATE_RO_JOB_AND_INPUT_MOUNTS_REQUIRED')
    need(not any(m['rw'] and overlap(Path(m['source']), SUP) for m in tm),
         'NO_RW_SUPERVISOR_NAMESPACE_ALIAS_ALLOWED')
    volumes = [m for m in dm if m['type'] == 'volume' and m['rw']]
    need(len(volumes) == 1 and volumes[0]['name'] == role_layout(p)['volume'],
         'EXCLUSIVE_ACTUAL_R03_DATABASE_VOLUME_REQUIRED')
    volume = json.loads(docker('volume', 'inspect', volumes[0]['name']))[0]
    expected_volume = Path(info['DockerRootDir']) / 'volumes' / volumes[0]['name'] / '_data'
    need(volume['Driver'] == 'local' and not volume.get('Options') and
         volume['Mountpoint'] == str(expected_volume) == volumes[0]['source'] and
         (volume.get('Labels') or {}).get('org.bonni.environment') == 'verein', 'OWN_LOCAL_R03_VOLUME_REQUIRED')
    need(all(not m['rw'] or m in volumes for m in dm), 'NO_OTHER_DB_RW_HOST_MOUNT_ALLOWED')
    expected_anchors = {role_layout(p)['root'], expected_volume.parent}
    need({Path(row['path']) for row in p['anchors']} == expected_anchors, 'EXACT_OWN_CLONE_FILE_AND_DB_ANCHORS_REQUIRED')
    for row in p['anchors']:
        anchor = Path(row['path'])
        private_directory(anchor)
        s = anchor.stat()
        need((s.st_dev, s.st_ino) == (row['device'], row['inode']), 'HOST_ANCHOR_IDENTITY_CHANGED')
        need(not any(anchor.is_relative_to(Path(m['source'])) for m in tm + dm),
             'HOST_FENCE_ANCHOR_MUST_NOT_BE_MOUNTED_IN_CONTAINER')
    pg_uid, pg_gid = [int(x) for x in db['Config']['User'].split(':')]
    db_root = expected_volume.lstat()
    need(stat.S_ISDIR(db_root.st_mode) and db_root.st_uid == pg_uid and db_root.st_gid == pg_gid and
         stat.S_IMODE(db_root.st_mode) == 0o700, 'ORIGINAL_PG_OWNER_AND_PRIVATE_STORAGE_PARENT_REQUIRED')
    db_links = collections.Counter()
    for directory, dirs, files in os.walk(expected_volume, followlinks=False):
        for name in ['.'] + dirs + files:
            path = Path(directory) if name == '.' else Path(directory) / name
            s = path.lstat()
            need(s.st_dev == db_root.st_dev and (stat.S_ISDIR(s.st_mode) or stat.S_ISREG(s.st_mode)),
                 'DB_STORAGE_SPECIAL_OR_EXTERNAL_FILE_DENIED')
            key = (s.st_dev, s.st_ino)
            inodes[key] = (s.st_mode, s.st_nlink)
            if stat.S_ISREG(s.st_mode):
                db_links[key] += 1
            need(len(inodes) <= 250000, 'FILE_FENCE_INODE_BUDGET_EXCEEDED')
    for key, count in db_links.items():
        need(inodes[key][1] == count, 'DB_STORAGE_HARDLINK_ALIAS_DENIED')
    bound = {target['Id'], db['Id']} | {w['containerId'] for w in writers}
    for cid in docker('ps', '-aq', '--no-trunc').decode().split():
        if cid in {target['Id'], db['Id']}:
            continue
        c = inspect(cid)
        need(p['network']['name'] not in c['NetworkSettings']['Networks'] or
             cid in bound and not c['State']['Running'], 'UNEXPLAINED_CONTAINER_NETWORK_OWNER')
        aliases = any(overlap(Path(m['source']), Path(b['source']))
                      for m in mounts(c, own=False) for b in tm + dm)
        need(not aliases or cid in bound and not c['State']['Running'], 'UNEXPLAINED_CONTAINER_MOUNT_OWNER')
    external_process_aliases(inodes, {target['Id'], db['Id']})
    cluster = docker('exec', '-e', 'PGOPTIONS=-cdefault_transaction_read_only=on -cstatement_timeout=2000',
                     db['Id'], 'psql', '-X', '-w', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', 'bonnix',
                     '-d', 'postgres', '-c', 'SELECT system_identifier::text FROM pg_control_system()').decode().strip()
    need(cluster == p['database']['clusterId'], 'ACTUAL_BOUND_PG_CLUSTER_REQUIRED')
    # Native restore may replace operational DB OIDs; they are not fence identity.
    result = {'schema': 'bonni.verein-private-fence-measurement/v1', 'operationId': p['operationId'],
              'command': mode, 'intentSha256': intent_sha, 'supervisorProfileSha256': profile_sha,
              'supervisorToolSha256': tool_sha, 'role': p['role'], 'host': p['host'],
              'target': {'containerId': target['Id'], 'imageId': target['Image'], **identities['target']},
              'database': {'containerId': db['Id'], 'imageId': db['Image'], 'clusterId': cluster, **identities['database']},
              'writerBindings': writers, 'networkBindings': {'docker': net, **namespaces},
              'mountBindings': {'target': tm, 'database': dm},
              'hostFileFenceBindings': {'anchors': p['anchors'], 'mountRoots': roots,
                                        'databaseRoot': {'device': db_root.st_dev, 'inode': db_root.st_ino,
                                                         'uid': pg_uid, 'gid': pg_gid, 'mode': 0o700}},
              'managementHoldBinding': management_hold(p)}
    for role, c in (('target', target), ('database', db)):
        after = inspect(c['Id'])
        need(after['State']['Running'] and process_identity(after) == identities[role], 'CONTAINER_CHANGED_DURING_MEASUREMENT')
    need(time.monotonic() - started <= 8, 'FRESH_COMPLETE_FENCE_MEASUREMENT_TIMEOUT')
    return result


def management_hold(p):
    if p['role'] == 'clone': return None
    paths = [Path('/var/lib/bonni-core/verein/data/serververwaltung-core.private.json'),
             Path('/var/lib/bonni-core/verein/data/serververwaltung/api.sock')]
    observed=[]
    for path in paths:
        try: path.lstat()
        except FileNotFoundError: observed.append({'path':str(path),'kind':'absent'})
        else: need(False,'PAIRED_VEREIN_REQUIRES_GENUINE_MANAGEMENT_HOLD_ADAPTER')
    return {'schema':'bonni.verein-observed-unpaired-hold/v1','absentPaths':observed,
            'writerBindingsSha256':digest(p['writers'])}


def forest_roots(profile,target_mounts,p):
    # Logical paths are fixed original Core paths; physical paths come only
    # from actual Docker mounts already bound by the signed role profile.
    roots=[]
    need(isinstance(profile.get('roots'),list) and len(profile['roots'])==4,
         'COMPLETE_FIXED_FOREST_ROOTS_REQUIRED')
    for row in profile['roots']:
        transaction.exact(row,['role','path'],'EXACT_FOREST_ROOT_BINDING_REQUIRED')
        need(transaction.FOREST_ROOTS.get(row['role'])==row['path'],
             'FIXED_CORE_CONTAINER_FOREST_ROOT_REQUIRED')
        logical=Path(row['path'])
        candidates=[m for m in target_mounts if logical==Path(m['destination'])
                    or logical.is_relative_to(Path(m['destination']))]
        need(candidates,'FOREST_ROLE_REQUIRES_ACTUAL_BOUND_MOUNT')
        mount=max(candidates,key=lambda m:len(Path(m['destination']).parts))
        physical=Path(mount['source'])/logical.relative_to(Path(mount['destination']))
        need(physical.is_absolute() and physical.resolve()==physical and physical.is_dir(),
             'PLAIN_FOREST_PHYSICAL_ROOT_REQUIRED')
        need(any(physical==Path(root['path']) or physical.is_relative_to(Path(root['path']))
                 for root in p['roots']) or not mount['rw'] and physical.is_relative_to(Path('/opt/bonni-core/verein/code')),
             'FOREST_PHYSICAL_ROOT_OUTSIDE_SIGNED_FILE_FENCE')
        roots.append({'role':row['role'],'path':str(physical)})
    return roots


def atomic_private(path, value, replace=False):
    temp = path.parent / ('.' + path.name + '.' + str(os.getpid()) + '.tmp')
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        with os.fdopen(fd, 'wb') as out:
            out.write(canonical(value) + b'\n')
            out.flush()
            os.fsync(out.fileno())
        if replace:
            private_file(path, 131072)
            os.replace(temp, path)
        else:
            os.link(temp, path, follow_symlinks=False)
            temp.unlink()
        d = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
        try:
            os.fsync(d)
        finally:
            os.close(d)
    finally:
        if temp.exists():
            temp.unlink()


def instant(offset=0):
    value = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=offset)
    return value.isoformat(timespec='milliseconds').replace('+00:00', 'Z')



def nft_rules(own_ip, peer_ip, database):
    rows=[{'table':{'family':'inet','name':'bonni_verein_transition'}}]
    for name in ('input','output','forward','dns_guard'):
        rows.append({'chain':{'family':'inet','table':'bonni_verein_transition','name':name,
                    'type':'filter','hook':'output' if name=='dns_guard' else name,
                    'prio':-300 if name=='dns_guard' else 0,'policy':'accept' if name=='dns_guard' else 'drop'}})
    def rule(chain,expr):
        rows.append({'rule':{'family':'inet','table':'bonni_verein_transition','chain':chain,'expr':expr}})
    rule('dns_guard',[match(payload('ip','daddr'),'127.0.0.11'),{'drop':None}])
    for proto in ('tcp','udp'):rule('dns_guard',[match(payload(proto,'dport'),53),{'drop':None}])
    for direction,iface in (('input','iifname'),('output','oifname')):
        for protocol,localhost in (('ip','127.0.0.1'),('ip6','::1')):
            rule(direction,[match({'meta':{'key':iface}},'lo'),match(payload(protocol,'saddr'),localhost),
                            match(payload(protocol,'daddr'),localhost),{'accept':None}])
        source,destination=(peer_ip,own_ip) if direction=='input' else (own_ip,peer_ip)
        to_database=(direction=='input')==database
        states={'set':['established','new']} if to_database else 'established'
        rule(direction,[match(payload('ip','saddr'),source),match(payload('ip','daddr'),destination),
                        match(payload('tcp','dport' if to_database else 'sport'),5432),
                        match({'ct':{'key':'state'}},states),{'accept':None}])
    enforce_nft_shape(rows,own_ip,peer_ip,database)
    return rows


def establish_fences(p):
    # This can only address the two signed own namespaces. Never host/global nft.
    current={role:inspect(p[role]['containerId']) for role in ('target','database')}
    identities={role:process_identity(c) for role,c in current.items()}
    host_ns=Path('/proc/self/ns/net').stat()
    host_identity={'device':host_ns.st_dev,'inode':host_ns.st_ino}
    for role,c in current.items():
        own_container(c,role,p)
        need(identities[role]==p[role]['processIdentity'],'SIGNED_PROCESS_START_CGROUP_OR_NAMESPACE_CHANGED')
        actual=identities[role]['netNamespace']
        # process_identity uses explicit device/inode fields, no textual ns ids.
        need(actual!=host_identity and actual!=process_identity(current['database' if role=='target' else 'target'])['netNamespace'],
             'HOST_OR_SHARED_NAMESPACE_FIREWALL_DENIED')
    for cid in docker('ps','-q','--no-trunc').decode().split():
        if cid in {c['Id'] for c in current.values()}:continue
        other=inspect(cid)
        need(other['State']['Running'] and type(other['State']['Pid']) is int and other['State']['Pid']>1,
             'UNRELATED_CONTAINER_CHANGED_DURING_NAMESPACE_AUDIT')
        ns=Path('/proc')/str(other['State']['Pid'])/'ns/net'
        actual=ns.stat()
        need(all({'device':actual.st_dev,'inode':actual.st_ino}!=i['netNamespace'] for i in identities.values()),
             'UNRELATED_CONTAINER_SHARES_NAMESPACE')
    for role,c in current.items():
        own_ip=p['network']['databaseIp' if role=='database' else 'targetIp']
        peer_ip=p['network']['targetIp' if role=='database' else 'databaseIp']
        rows=nft_rules(own_ip,peer_ip,role=='database')
        need(digest(rows)==p['network'][role+'NftSha256'],'SIGNED_NFT_MATRIX_REQUIRED')
        fd=os.open('/proc/'+str(identities[role]['pid'])+'/ns/net',os.O_RDONLY|os.O_CLOEXEC)
        try:
            state=os.fstat(fd)
            need({'device':state.st_dev,'inode':state.st_ino}==identities[role]['netNamespace'],
                 'NAMESPACE_CHANGED_BEFORE_FENCE')
            commands={'nftables':[{'flush':{'ruleset':None}}]+[{'add':row} for row in rows]}
            subprocess.run(['nsenter','--net=/proc/self/fd/'+str(fd),'--','nft','-j','-f','-'],
                           input=canonical(commands),stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                           check=True,timeout=4,pass_fds=(fd,),
                           env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LC_ALL':'C'})
        finally:os.close(fd)
        need(process_identity(inspect(c['Id']))==identities[role],'NAMESPACE_CHANGED_DURING_FENCE')
        namespace_projection(c,identities[role],p['network'],role=='database')


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('command',choices=MODES);ap.add_argument('operationId')
    ap.add_argument('--establish-fences',action='store_true')
    args=ap.parse_args()
    need(sys.platform=='linux' and os.geteuid()==0 and os.getegid()==0,'ROOT_LINUX_OPERATOR_REQUIRED')
    need(sys.flags.isolated==1,'ISOLATED_PYTHON_HOST_INTERPRETER_REQUIRED')
    need(re.fullmatch(UUID,args.operationId),'FIXED_V4_OPERATION_ID_REQUIRED');os.umask(0o077)
    private_ancestors(BASE)
    need(stat.S_ISSOCK(Path('/var/run/docker.sock').stat().st_mode),'LOCAL_ROOTFUL_DOCKER_SOCKET_REQUIRED')
    for path in (SUP,SUP/'inputs',SUP/'jobs',SUP/'container-root',SUP/'measurements',SUP/'results',
                 SUP/'journals',SUP/'seals',SUP/'inputs'/args.operationId):private_directory(path)
    inputs=SUP/'inputs'/args.operationId
    plan=transaction.parse_json(private_file(inputs/'supervisor-plan.json',4194304))
    role,p,plan_sha=transaction.select_profile(plan,args.operationId,args.command)
    validate_profile(p,args.operationId)
    envelope=transaction.parse_json(private_file(inputs/'transition-intent.json',67108864))
    signed=envelope.get('signed',{});intent_sha=digest(signed);profile_sha=digest(p)
    tool_sha=digest({'supervisor':digest(Path(__file__).read_bytes()),
                     'transaction':digest(Path(__file__).with_name('verein_host_transaction.py').read_bytes())})
    need(signed.get('operationId')==args.operationId and
         signed.get('targetEvidence',{}).get('coreImageId')==p['target']['imageId'] and
         signed.get('migration',{}).get('supervisorPlanSha256')==plan_sha,
         'SIGNED_ROLE_PLAN_AND_IMAGE_BINDING_REQUIRED')
    integrity_sha=signed.get('targetEvidence',{}).get('coreIntegritySha256')
    need(sha(integrity_sha),'SIGNED_CORE_INTEGRITY_BINDING_REQUIRED')
    lock_fd=os.open(SUP/'operation.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
    state=os.fstat(lock_fd)
    need(stat.S_ISREG(state.st_mode) and state.st_nlink==1 and state.st_uid==0 and
         stat.S_IMODE(state.st_mode)==0o600,'PRIVATE_SUPERVISOR_LOCK_REQUIRED')
    fcntl.flock(lock_fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    target=inspect(p['target']['containerId']);own_container(target,'target',p)
    # No lease, DB read or firewall mutation precedes the original Core verifier.
    raw=docker('exec','--user','0:0',target['Id'],'node',RUNTIME+'verein-transition-cli.mjs',
               'verify',args.command,args.operationId,timeout=15,maximum=65536)
    verified=transaction.parse_json(raw)
    expected={'schema':'bonni.verein-verified-supervisor-command/v1','operationId':args.operationId,
              'environment':'verein','command':args.command,'role':role,'intentSha256':intent_sha,
              'supervisorPlanSha256':plan_sha,'profileSha256':profile_sha,'coreIntegritySha256':integrity_sha}
    need(verified==expected,'ORIGINAL_CORE_AND_RELEASE_INPUT_CHECK_REQUIRED')
    user_profile=transaction.parse_json(private_file(inputs/'user-file-profile.json',16777216))
    need(user_profile.get('operationId')==args.operationId and
         digest(user_profile)==signed.get('migration',{}).get('userFileProfileSha256'),
         'SIGNED_COMPLETE_USER_FILE_PROFILE_REQUIRED')
    physical_roots=forest_roots(user_profile,mounts(target),p)
    current_forest=transaction.capture_forest(physical_roots)
    original_inventory=inputs/'source-file-inventory.json'
    if original_inventory.exists():
        source_forest=transaction.parse_json(private_file(original_inventory,67108864))
    else:
        source_forest=current_forest
        transaction.validate_forest_profile(user_profile,source_forest)
        atomic_private(original_inventory,source_forest)
    transaction.validate_forest_profile(user_profile,source_forest)
    need(digest(transaction.user_data_projection(user_profile,source_forest))==
         signed.get('sourceEvidence',{}).get('fileInventorySha256'),
         'ORIGINAL_SOURCE_DATA_PROJECTION_BINDING_REQUIRED')
    transaction.assert_preserved_forest(user_profile,source_forest,current_forest)
    journal=transaction.Journal(SUP/'journals'/(args.operationId+'-'+role+'.jsonl'),
                                args.operationId,intent_sha,plan_sha,profile_sha,role)
    if role=='promote':
        # Additional host continuity only; the original Core still requires the
        # completed rehearsal RELEASE signature. This creates no release grant.
        old_journal=transaction.Journal(SUP/'journals'/(args.operationId+'-rehearsal.jsonl'),
                         args.operationId,intent_sha,plan_sha,digest(plan['profiles']['rehearsal']),'rehearsal')
        host_seal=transaction.parse_json(private_file(SUP/'seals'/(args.operationId+'-rehearsal.json')))
        transaction.validate_rehearsal_seal(host_seal,old_journal)
    if args.establish_fences:establish_fences(p)
    first=measure(p,args.command,intent_sha,profile_sha,tool_sha)
    measurement_sha=digest(first)
    name=args.operationId+'-'+args.command+'-'+str(time.time_ns())
    atomic_private(SUP/'measurements'/(name+'.json'),first)
    start_record=journal.append('command-started',args.command,measurement_sha)
    job=SUP/'jobs'/(args.operationId+'.json')
    need(not job.exists(),'EXISTING_JOB_REQUIRES_EXPLICIT_ROOT_RECOVERY_REVIEW')
    output_path,error_path=SUP/'results'/(name+'.stdout'),SUP/'results'/(name+'.stderr')
    stop=threading.Event();fault=[];mutex=threading.Lock()
    latest=[time.monotonic()];active=[False]
    def withdraw():
        with mutex:
            if active[0]:
                try:job.unlink()
                except FileNotFoundError:pass
                active[0]=False
    def heartbeat():
        try:
            while not stop.is_set():
                with mutex:
                    need(time.monotonic()-latest[0]<=15,'ACTUAL_FENCE_MEASUREMENT_STALE')
                    lease={'schema':'bonni.verein-private-supervision/v2','operationId':args.operationId,
                           'command':args.command,'role':role,'intentSha256':intent_sha,
                           'supervisorPlanSha256':plan_sha,'profileSha256':profile_sha,
                           'coreIntegritySha256':integrity_sha,'targetImageId':target['Image'],
                           'measurementSha256':measurement_sha,'supervisorToolSha256':tool_sha,
                           'targetContainerId':target['Id'],'journalHeadSha256':start_record['sha256'],
                           'journalSequence':start_record['sequence'],
                           'targetIdentity':{'pidNamespace':first['target']['pidNamespace'],
                                             'mountNamespace':first['target']['mountNamespace'],
                                             'cgroupNamespace':first['target']['cgroupNamespace'],
                                             'initStartTicks':first['target']['startTicks']},
                           'phase':'writers-fenced','updatedAt':instant(),'expiresAt':instant(20)}
                    atomic_private(job,lease,replace=active[0]);active[0]=True
                stop.wait(5)
        except BaseException as error:
            fault.append(error);stop.set();withdraw()
    process=None;thread=None;completed=False
    def interrupted(signum,frame):raise RuntimeError('HOST_SUPERVISOR_INTERRUPTED')
    signal.signal(signal.SIGTERM,interrupted);signal.signal(signal.SIGINT,interrupted)
    started=time.monotonic()
    try:
        thread=threading.Thread(target=heartbeat,name='private-lease',daemon=True);thread.start()
        for _ in range(100):
            with mutex:ready=active[0]
            if ready or fault:break
            time.sleep(.01)
        need(not fault and ready,'FRESH_ROOT_LEASE_PUBLICATION_FAILED')
        with output_path.open('xb') as out,error_path.open('xb') as err:
            process=subprocess.Popen(['docker','--host','unix:///var/run/docker.sock','exec','--user','0:0',
                                      target['Id'],'node',RUNTIME+'verein-transition-cli.mjs',args.command,args.operationId],
                                     stdin=subprocess.DEVNULL,stdout=out,stderr=err,start_new_session=True,
                                     env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','LC_ALL':'C','HOME':'/root'})
        while process.poll() is None:
            need(not fault,'FRESH_ROOT_LEASE_FAILED')
            observed=measure(p,args.command,intent_sha,profile_sha,tool_sha)
            need(digest(observed)==measurement_sha,'IMMUTABLE_FENCE_COHORT_CHANGED')
            with mutex:latest[0]=time.monotonic()
            need(output_path.stat().st_size<=67108864 and error_path.stat().st_size<=67108864,
                 'PRIVATE_CLI_OUTPUT_BUDGET_EXCEEDED')
            need(time.monotonic()-started<p['maximumSeconds'],'FINITE_SUPERVISOR_DEADLINE_EXCEEDED')
            try:process.wait(timeout=1)
            except subprocess.TimeoutExpired:pass
        need(not fault and process.returncode==0,'ORIGINAL_TRANSITION_CLI_FAILED_SEE_PRIVATE_RESULT')
        need(digest(measure(p,args.command,intent_sha,profile_sha,tool_sha))==measurement_sha,
             'FINAL_IMMUTABLE_FENCE_COHORT_CHANGED')
        result=transaction.parse_json(private_file(output_path,67108864))
        result_sha=transaction.validate_core_result(result,args.command,args.operationId,role,
                                                     intent_sha,plan_sha,profile_sha)
        need(result['coreIntegritySha256']==integrity_sha,'ACTUAL_CORE_RESULT_INTEGRITY_CHANGED')
        preserved_forest=transaction.capture_forest(physical_roots)
        transaction.assert_preserved_forest(user_profile,source_forest,preserved_forest)
        journal.append('command-completed',args.command,result_sha);completed=True
        if args.command=='seal':
            seal=transaction.completed_rehearsal_seal(journal,result)
            atomic_private(SUP/'seals'/(args.operationId+'-rehearsal.json'),seal)
        receipt={'schema':'bonni.verein-private-supervisor-result/v2','operationId':args.operationId,
                 'command':args.command,'role':role,'intentSha256':intent_sha,'supervisorPlanSha256':plan_sha,
                 'profileSha256':profile_sha,'coreIntegritySha256':integrity_sha,'measurementSha256':measurement_sha,
                 'journalHeadSha256':journal.read()[-1]['sha256'],'coreResultSha256':result_sha,
                 'sourceForestSha256':digest(source_forest),'observedForestSha256':digest(preserved_forest),
                 'cliStdoutSha256':digest(output_path.read_bytes()),'cliStderrSha256':digest(error_path.read_bytes()),
                 'finishedAt':instant()}
        atomic_private(SUP/'results'/(name+'.json'),receipt)
        print(json.dumps({'status':'private-supervised-command-completed','receipt':name+'.json',
                          'role':role,'measurementSha256':measurement_sha}))
    finally:
        stop.set()
        if thread is not None:thread.join(timeout=2)
        withdraw()
        if not completed:
            journal.append('command-failed',args.command,digest({'failure':'incomplete-protected-command'}))
        if process is not None and process.poll() is None:
            os.killpg(process.pid,signal.SIGTERM)
            docker('stop','--time','3',target['Id'],timeout=8)
        os.close(lock_fd)


if __name__=='__main__':
    try:main()
    except (RuntimeError,OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError) as error:
        reason=str(error) if isinstance(error,RuntimeError) else type(error).__name__
        print(json.dumps({'status':'failed','reason':reason}));raise SystemExit(1)
