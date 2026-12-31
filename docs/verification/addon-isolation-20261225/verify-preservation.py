import hashlib
import json
import pathlib
import subprocess
import sys

root = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else '.').resolve()
base = 'a0ba509bc891564286867ae41b06a9a1a8040cf0'
groups = {
    'frontend': ['apps/frontend'],
    'originalReference': ['migration/typescript'],
    'databaseSchema': ['apps/backend/prisma'],
    'dependencyLock': ['package-lock.json'],
    'domainServices': ['apps/backend/src/platform/security/nfc/service.ts', 'apps/backend/src/platform/security/presence/service.ts'],
}
result = {'schema': 'bonni.addon-isolation-preservation/v1', 'baseCommit': base,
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
output = root / 'docs/verification/addon-isolation-20261225/preservation.json'
output.parent.mkdir(parents=True, exist_ok=True)
output.write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result, indent=2))
