import hashlib
import json
import pathlib
import subprocess
import sys

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else '.').resolve()
base = 'ea24cd39a987d8dfb759d179c446a9f8f19ecdd1'
groups = {
    'frontend': ['apps/frontend'],
    'originalReference': ['migration/typescript'],
    'databaseSchema': ['apps/backend/prisma'],
    'dependencyLock': ['package-lock.json'],
    'domainServices': ['apps/backend/src/platform/security/nfc/service.ts', 'apps/backend/src/platform/security/presence/service.ts'],
}
result = {'schema': 'bonni.native-preservation/v1', 'baseCommit': base,
          'originalCheckpointCommit': '097b85d44ff14becb792b4addf5edc69eddb9c30',
          'baseTree': subprocess.check_output(['git', 'rev-parse', base + '^{tree}'], cwd=root, text=True).strip(),
          'scope': 'Tracked original files and nonignored additions; generated ignored build output excluded', 'groups': {}}
for group, paths in groups.items():
    entries = subprocess.check_output(['git', 'ls-tree', '-rz', base, '--', *paths], cwd=root).split(b'\0')
    manifest = []
    for entry in entries:
        if not entry:
            continue
        header, name = entry.split(b'\t', 1)
        mode, kind, expected = header.split()
        assert kind == b'blob'
        path = name.decode()
        content = (root / path).read_bytes()
        actual = hashlib.sha1(b'blob ' + str(len(content)).encode() + b'\0' + content).hexdigest()
        assert actual == expected.decode(), path
        manifest.append({'path': path, 'sha256': hashlib.sha256(content).hexdigest(), 'bytes': len(content)})
    assert not subprocess.check_output(['git', 'ls-files', '--others', '--exclude-standard', '--', *paths], cwd=root), group
    result['groups'][group] = {'files': len(manifest), 'byteIdentical': True,
                               'manifestSha256': hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest()}
output = root / 'docs/verification/native-nfc-presence-20261225/preservation.json'
output.parent.mkdir(parents=True, exist_ok=True)
output.write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result, indent=2))
