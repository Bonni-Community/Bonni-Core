"""Package the built Core/Stüberl review sources without local dependencies or secrets."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument("root", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("--prefix", default="")
parser.add_argument("--version", required=True)
args = parser.parse_args()
root = args.root.resolve()
if args.output.exists():
    raise SystemExit("Refusing to overwrite an existing package")
excluded = {"node_modules", ".git", ".cache", ".vite", "coverage", "__pycache__"}
files = []
for folder, directories, names in os.walk(root, followlinks=False):
    directories[:] = sorted(d for d in directories if d not in excluded)
    for name in sorted(names):
        path = Path(folder) / name
        relative = path.relative_to(root).as_posix()
        if name.endswith((".tsbuildinfo", ".pyc", ".zip", ".tgz", ".p12", ".pfx")) or name in {"SHA256SUMS", "BUILD-METADATA.json", ".DS_Store"}:
            continue
        if name.startswith(".env") and name != ".env.example":
            continue
        mode = path.lstat().st_mode
        if stat.S_ISLNK(mode) or not stat.S_ISREG(mode):
            raise SystemExit(f"Unsupported package entry: {relative}")
        if any(c in relative for c in "\r\n\x00"):
            raise SystemExit("Unsafe package filename")
        content = path.read_bytes()
        if re.search(rb"^-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\r?$", content, re.M):
            raise SystemExit(f"Private key is not a review artifact: {relative}")
        files.append((relative, path, mode, hashlib.sha256(content).hexdigest(), len(content)))
metadata = {"schemaVersion": "bonni.desktop-review-build/v1", "version": args.version,
            "sourceFiles": len(files), "sourceBytes": sum(f[4] for f in files),
            "productionSigningPerformed": False, "productionDeploymentPerformed": False,
            "scope": "Source and built review package; no local node_modules, operator profiles or private signing keys. See product documentation for tests and blocked historical checks."}
meta = (json.dumps(metadata, indent=2, ensure_ascii=False) + "\n").encode()
sums = "\n".join(sorted([f"{f[3]}  {f[0]}" for f in files] + [f"{hashlib.sha256(meta).hexdigest()}  BUILD-METADATA.json"])) + "\n"
prefix = args.prefix.strip("/")
if prefix and (".." in prefix.split("/") or "\\" in prefix):
    raise SystemExit("Invalid prefix")
def arcname(name):
    return f"{prefix}/{name}" if prefix else name
args.output.parent.mkdir(parents=True, exist_ok=True)
try:
    with zipfile.ZipFile(args.output, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for name, path, mode, digest, size in files:
            content = path.read_bytes()
            if len(content) != size or hashlib.sha256(content).hexdigest() != digest:
                raise RuntimeError(f"Source changed during packaging: {name}")
            info = zipfile.ZipInfo(arcname(name), (2026, 12, 19, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | stat.S_IMODE(mode)) << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, content)
        archive.writestr(arcname("BUILD-METADATA.json"), meta)
        archive.writestr(arcname("SHA256SUMS"), sums.encode())
    with zipfile.ZipFile(args.output) as archive:
        if archive.testzip() is not None:
            raise RuntimeError("Archive CRC verification failed")
        for name, _, _, digest, _ in files:
            if hashlib.sha256(archive.read(arcname(name))).hexdigest() != digest:
                raise RuntimeError(f"Archive bytes differ: {name}")
        assert archive.read(arcname("BUILD-METADATA.json")) == meta
        assert archive.read(arcname("SHA256SUMS")) == sums.encode()
    print(json.dumps({"file": str(args.output.resolve()), "version": args.version,
        "bytes": args.output.stat().st_size, "sha256": hashlib.sha256(args.output.read_bytes()).hexdigest(),
        "files": len(files) + 2, "crcVerified": True, "bytesVerified": True}))
except BaseException:
    args.output.unlink(missing_ok=True)
    raise
