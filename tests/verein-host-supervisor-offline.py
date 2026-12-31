#!/usr/bin/env python3
"""Synthetic boundary tests only; no Docker, namespaces, database or host actions."""
import copy
import importlib.util
import json
from pathlib import Path
import subprocess
import os
import tempfile
import unittest
from unittest.mock import patch

SOURCE = Path(__file__).resolve().parents[1] / 'apps/backend/scripts/runtime/verein-host-supervisor.py'
spec = importlib.util.spec_from_file_location('verein_supervisor', SOURCE)
supervisor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(supervisor)


def fixture(database=False):
    own, peer = ('172.28.40.2', '172.28.40.3') if database else ('172.28.40.3', '172.28.40.2')
    rows = [{'table': {'family': 'inet', 'name': 'bonni_verein_transition'}}]
    for name in ('input', 'output', 'forward', 'dns_guard'):
        rows.append({'chain': {'family': 'inet', 'table': 'bonni_verein_transition', 'name': name,
                              'type': 'filter', 'hook': 'output' if name == 'dns_guard' else name,
                              'prio': -300 if name == 'dns_guard' else 0,
                              'policy': 'accept' if name == 'dns_guard' else 'drop'}})
    def rule(chain, expression):
        rows.append({'rule': {'family': 'inet', 'table': 'bonni_verein_transition', 'chain': chain, 'expr': expression}})
    def m(left, right, op='=='):
        return {'match': {'left': left, 'right': right, 'op': op}}
    def pl(protocol, field):
        return {'payload': {'protocol': protocol, 'field': field}}
    rule('dns_guard', [m(pl('ip', 'daddr'), '127.0.0.11'), {'drop': None}])
    for proto in ('tcp', 'udp'):
        rule('dns_guard', [m(pl(proto, 'dport'), 53), {'drop': None}])
    for direction, iface in (('input', 'iifname'), ('output', 'oifname')):
        for proto, address in (('ip', '127.0.0.1'), ('ip6', '::1')):
            rule(direction, [m({'meta': {'key': iface}}, 'lo'), m(pl(proto, 'saddr'), address),
                             m(pl(proto, 'daddr'), address), {'accept': None}])
        to_database = (direction == 'input') == database
        src, dst = (peer, own) if direction == 'input' else (own, peer)
        states = ['new', 'established'] if to_database else 'established'
        rule(direction, [m(pl('ip', 'saddr'), src), m(pl('ip', 'daddr'), dst),
                         m(pl('tcp', 'dport' if to_database else 'sport'), 5432),
                         m({'ct': {'key': 'state'}}, states, 'in'), {'accept': None}])
    return {'nftables': rows}, own, peer


class Boundary(unittest.TestCase):
    def test_production_fence_producer_is_accepted_by_independent_closed_matrix(self):
        for database in (False,True):
            _,own,peer=fixture(database)
            rows=supervisor.nft_rules(own,peer,database)
            self.validate(({'nftables':rows},own,peer),database)
    def validate(self, value, database=False):
        raw, own, peer = value
        supervisor.enforce_nft_shape(supervisor.nft_projection(raw), own, peer, database)

    def reject(self, value, reason):
        with self.assertRaisesRegex(RuntimeError, reason):
            self.validate(value)

    def test_exact_target_rules(self):
        self.validate(fixture())

    def test_exact_database_rules(self):
        self.validate(fixture(True), True)

    def test_missing_pre_dnat_guard(self):
        value = fixture()
        value[0]['nftables'] = [r for r in value[0]['nftables'] if r.get('rule', {}).get('chain') != 'dns_guard']
        self.reject(value, 'EXPLICIT_PRE_DNAT')

    def test_guard_after_dnat(self):
        value = fixture()
        for row in value[0]['nftables']:
            if row.get('chain', {}).get('name') == 'dns_guard':
                row['chain']['prio'] = 0
        self.reject(value, 'PRE_DNAT_GUARD_HOOK')

    def test_docker_dns_loopback_prefix(self):
        value = fixture()
        for row in value[0]['nftables']:
            r = row.get('rule', {})
            if r.get('chain') == 'output' and r['expr'][1].get('match', {}).get('right') == '127.0.0.1':
                r['expr'][1]['match']['right'] = {'prefix': {'addr': '127.0.0.0', 'len': 8}}
        self.reject(value, 'EXACT_LOOPBACK')

    def test_udp_guard_omitted(self):
        value = fixture()
        value[0]['nftables'] = [row for row in value[0]['nftables'] if not (
            row.get('rule', {}).get('chain') == 'dns_guard' and
            row['rule']['expr'][0]['match']['left'] == {'payload': {'protocol': 'udp', 'field': 'dport'}})]
        self.reject(value, 'EXPLICIT_PRE_DNAT')

    def test_other_peer(self):
        value = fixture()
        for row in value[0]['nftables']:
            if row.get('rule', {}).get('chain') == 'output' and len(row['rule']['expr']) == 5:
                row['rule']['expr'][1]['match']['right'] = '172.28.40.4'
        self.reject(value, 'EXACT_LOOPBACK')

    def test_extra_established_accept(self):
        value = fixture()
        value[0]['nftables'].append({'rule': {'family': 'inet', 'table': 'bonni_verein_transition', 'chain': 'output',
                                              'expr': [{'accept': None}]}})
        self.reject(value, 'EXACT_LOOPBACK')

    def test_forward_accept(self):
        value = fixture()
        value[0]['nftables'].append({'rule': {'family': 'inet', 'table': 'bonni_verein_transition', 'chain': 'forward',
                                              'expr': [{'accept': None}]}})
        self.reject(value, 'NO_FORWARD_ACCEPT')

    def test_additional_nat_table(self):
        value = fixture()
        value[0]['nftables'].append({'table': {'family': 'ip', 'name': 'nat'}})
        self.reject(value, 'ONLY_EXACT_PRIVATE_NAMESPACE')

    def test_related_connection(self):
        value = fixture()
        for row in value[0]['nftables']:
            if row.get('rule', {}).get('chain') == 'output' and len(row['rule']['expr']) == 5:
                row['rule']['expr'][3]['match']['right'].append('related')
        self.reject(value, 'EXACT_LOOPBACK')

    def test_counter_not_silently_removed(self):
        value = fixture()
        value[0]['nftables'][-1]['rule']['expr'].insert(0, {'counter': {'packets': 0, 'bytes': 0}})
        self.reject(value, 'EXACT_LOOPBACK')

    def test_unknown_profile_boolean(self):
        with self.assertRaisesRegex(RuntimeError, 'EXACT_SUPERVISOR_PROFILE'):
            supervisor.validate_profile({'stopped': True, 'healthy': True}, 'no-id')

    def test_preload_and_node_loader_environment_rejected_before_docker(self):
        for key in ('NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'BASH_ENV', 'OPENSSL_CONF'):
            with self.subTest(key=key), patch.object(supervisor, 'docker') as engine:
                with self.assertRaisesRegex(RuntimeError, 'PRELOAD_LOADER_OR_DEBUGGER'):
                    supervisor.container_environment({'Config': {'Env': [key + '=/synthetic']}}, 'target')
                engine.assert_not_called()

    def test_capture_manager_bridge_environment_rejected(self):
        for key in ('BONNI_CAPTURE_PRIVATE_ROOT', 'BONNI_SERVER_MANAGER_SOCKET', 'MASTER_KEY', 'BONNI_NETWORK_BRIDGE_KEY'):
            with self.subTest(key=key), patch.object(supervisor, 'docker') as engine:
                with self.assertRaisesRegex(RuntimeError, 'ONLY_FIXED_IMAGE_ENV_NO_MANAGER_CAPTURE_BRIDGE_OR_SECRET_ENV'):
                    supervisor.container_environment({'Config': {'Env': [key + '=synthetic']}}, 'target')
                engine.assert_not_called()

    def test_environment_is_bound_without_secret_output(self):
        c = {'Config': {'Env': ['PRIVATE_VALUE=synthetic-secret-one']}, 'HostConfig': {}}
        first = supervisor.security(c)
        c['Config']['Env'] = ['PRIVATE_VALUE=synthetic-secret-two']
        second = supervisor.security(c)
        self.assertNotEqual(first['environmentSha256'], second['environmentSha256'])
        self.assertNotIn('synthetic-secret', json.dumps(first) + json.dumps(second))

    def test_image_environment_override_rejected(self):
        original = ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'NODE_ENV=production']
        c = {'Image': 'sha256:' + '1' * 64, 'Config': {'Env': original + ['NODE_VERSION=99.0.0']}}
        with patch.object(supervisor, 'docker', return_value=json.dumps([{'Config': {'Env': original}}]).encode()):
            with self.assertRaisesRegex(RuntimeError, 'NO_CONTAINER_ENVIRONMENT_OVERRIDE_ALLOWED'):
                supervisor.container_environment(c, 'target')

    def test_external_readonly_descriptor_is_retained_path(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            process = root / '1234567'
            (process / 'fd').mkdir(parents=True)
            (process / 'cgroup').write_text('0::/unrelated.service')
            (process / 'cwd').symlink_to(root)
            (process / 'root').symlink_to(root)
            file = root / 'business-data'
            file.write_bytes(b'synthetic')
            (process / 'fd' / '8').symlink_to(file)
            (process / 'maps').write_text('')
            s = file.stat()
            with patch.object(supervisor, 'Path', lambda x: root if x == '/proc' else Path(x)):
                with self.assertRaisesRegex(RuntimeError, 'EXTERNAL_PROCESS_RETAINED_COHORT_FD'):
                    supervisor.external_process_aliases({(s.st_dev, s.st_ino): (s.st_mode, 1)}, set())

    def test_external_readonly_mapping_is_retained_path(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            process = root / '1234567'
            (process / 'fd').mkdir(parents=True)
            (process / 'cgroup').write_text('0::/unrelated.service')
            (process / 'cwd').symlink_to(root)
            (process / 'root').symlink_to(root)
            file = root / 'business-data'
            file.write_bytes(b'synthetic')
            s = file.stat()
            (process / 'maps').write_text(f'01000000-01001000 r--s 00000000 {os.major(s.st_dev):x}:{os.minor(s.st_dev):x} {s.st_ino} /synthetic\n')
            with patch.object(supervisor, 'Path', lambda x: root if x == '/proc' else Path(x)):
                with self.assertRaisesRegex(RuntimeError, 'EXTERNAL_PROCESS_RETAINED_COHORT_MAP'):
                    supervisor.external_process_aliases({(s.st_dev, s.st_ino): (s.st_mode, 1)}, set())

    def test_nonroot_cannot_reach_docker(self):
        if __import__('os').geteuid() == 0:
            self.skipTest('nonroot execution assertion needs a nonroot test process')
        r = subprocess.run(['python3', str(SOURCE), 'rehearse', '17eb7ab0-898f-4818-9691-c4670ce07318'],
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(json.loads(r.stdout)['reason'], 'ROOT_LINUX_OPERATOR_REQUIRED')


if __name__ == '__main__':
    unittest.main(verbosity=2)
