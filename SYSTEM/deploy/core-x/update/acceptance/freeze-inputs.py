#!/usr/bin/env python3
"""Freeze reviewed source, actual add-on runtime and public image pins only."""
import argparse
import hashlib
import io
import json
import re
from pathlib import Path
import shutil
import stat
import subprocess
import tarfile

HOST_ROOT = '/opt/bonni-managed-core-x-acceptance'


def digest(file):
    value = hashlib.sha256()
    with file.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(chunk)
    return value.hexdigest()


def safe_file(file):
    info = file.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError(f'not a plain single-link source file: {file}')
    return info


def write_tar(root, names, output):
    inventory = []
    with output.open('xb') as raw:
        with tarfile.open(fileobj=raw, mode='w', format=tarfile.USTAR_FORMAT) as archive:
            for name in sorted(set(names)):
                if name.startswith('/') or any(p in ('', '.', '..') for p in name.split('/')):
                    raise ValueError('unsafe source path')
                file = root / name
                before = safe_file(file)
                data = file.read_bytes()
                after = file.lstat()
                if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                    raise ValueError(f'source changed during freeze: {name}')
                if re.search(rb'-----BEGIN (?:(?:RSA|EC|ENCRYPTED|OPENSSH) )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]{32,}-----END ', data):
                    raise ValueError(f'private key in frozen input: {name}')
                item = tarfile.TarInfo(name)
                item.size = len(data)
                item.mode = 0o755 if before.st_mode & 0o111 else 0o644
                item.uid = item.gid = item.mtime = 0
                item.uname = item.gname = ''
                archive.addfile(item, io.BytesIO(data))
                inventory.append({'path': name, 'sha256': hashlib.sha256(data).hexdigest(), 'sizeBytes': len(data)})
    output.chmod(0o600)
    return inventory


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--addon-runtime', required=True, type=Path)
    parser.add_argument('--base-images', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    options = parser.parse_args()
    source = options.source.resolve(strict=True)
    addon = options.addon_runtime.resolve(strict=True)
    output = options.output.parent.resolve(strict=True) / options.output.name
    output.mkdir(mode=0o700)
    names = subprocess.check_output(['git', 'ls-files', '-c', '-o', '--exclude-standard', '-z'], cwd=source).decode().split('\0')
    excluded = ('migration/', 'docs/verification/', 'verification/', 'installable0123/', 'publish0123/')
    names = [name for name in names if name and not name.startswith(excluded) and
             '/node_modules/' not in '/' + name and '/dist/' not in '/' + name and
             '/__pycache__/' not in '/' + name and
             not name.endswith(('.tsbuildinfo', '.bonni', '.bonni-key')) and
             name not in ('CORE-INTEGRITY.json', 'CORE-INTEGRITY.pending.json') and
             not name.startswith('.env')]
    core_inventory = write_tar(source, names, output / 'source.tar')
    addon_names = [p.relative_to(addon).as_posix() for p in addon.rglob('*') if not p.is_dir()]
    addon_inventory = write_tar(addon, addon_names, output / 'addon.tar')
    safe_file(options.base_images)
    shutil.copyfile(options.base_images, output / 'base-images.json')
    (output / 'base-images.json').chmod(0o600)
    acceptance = output / 'acceptance'
    acceptance.mkdir(mode=0o700)
    for file in sorted((source / 'deploy/core-x/update/acceptance').iterdir()):
        if file.is_file() and file.name not in ('input.json', 'plan.json', 'BUNDLE.sha256'):
            safe_file(file)
            target = acceptance / file.name
            shutil.copyfile(file, target)
            target.chmod(0o700 if file.suffix == '.sh' else 0o600)
    spec = {'schema': 'bonni.managed-docker-acceptance-input/v1', 'root': HOST_ROOT}
    for field, filename in [('source', 'source.tar'), ('addon', 'addon.tar'), ('baseImages', 'base-images.json')]:
        spec[field] = {'path': HOST_ROOT + '/' + filename, 'sha256': digest(output / filename)}
    (acceptance / 'input.json').write_text(json.dumps(spec, indent=2) + '\n')
    (acceptance / 'input.json').chmod(0o600)
    (acceptance / 'source-inventory.json').write_text(json.dumps({'core': core_inventory, 'addon': addon_inventory}, indent=2) + '\n')
    (acceptance / 'source-inventory.json').chmod(0o600)
    checksums = []
    for file in sorted(output.rglob('*')):
        if file.is_file():
            checksums.append(digest(file) + '  ' + file.relative_to(output).as_posix())
    (acceptance / 'BUNDLE.sha256').write_text('\n'.join(checksums) + '\n')
    (acceptance / 'BUNDLE.sha256').chmod(0o600)
    print(json.dumps({'output': str(output), 'sourceSha256': spec['source']['sha256'],
                      'coreFiles': len(core_inventory), 'addonFiles': len(addon_inventory),
                      'privateKeysIncluded': False, 'published': False}))


if __name__ == '__main__':
    main()
