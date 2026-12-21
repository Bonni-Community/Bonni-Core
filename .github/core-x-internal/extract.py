"""Stage Bonni Core x sources and optional site declarations for a fresh build."""

import argparse
import hashlib
import json
import re
import stat
import tempfile
import zipfile
from pathlib import Path


MIB = 1024 * 1024
WORKSPACES = {
    "apps/api": "@bonni/core-api-x", "apps/backend": "@bonni/core-backend-x",
    "apps/frontend": "@bonni/core-frontend-x", "packages/contracts": "@bonni/core-contracts",
    "packages/http": "@bonni/core-http",
}
GENERATED = tuple(f"{name}/dist/" for name in WORKSPACES) + (
    "apps/backend/public/system/", "apps/backend/prisma/domains/assembled/",
)
ROOT_FILES = {"package.json", "package-lock.json", "tsconfig.base.json", "tsconfig.tests.json",
              "apps/APP-INSTALL-TRUST.json"}
PRIVATE = re.compile(
    r"(?i)(?:\.env(?!\.example$).*|\.git|\.ssh|\.netrc|\.npmrc|\.pypirc|\.git-credentials|"
    r"\.aws|\.docker|private|secrets?|credentials?|id_(?:rsa|dsa|ecdsa|ed25519)|"
    r".*\.(?:pem|pfx|p12|key|bonni|bonni-key|jks)|(?:.*[._-])?(?:private|secrets?|credentials?)\.json)"
)
PRIVATE_CONTENT = re.compile(
    rb"(?m)^-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED |DSA )?PRIVATE KEY-----\r?$|"
    rb"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})"
)
SENSITIVE_FIELD = re.compile(
    r"(?:password|passphrase|privatekey(?:pem)?|(?:access|refresh|api|github)?token|"
    r"clientsecret|apikey|databaseurl|masterkey|credential|secret)", re.I
)


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def safe_path(name):
    parts = name.split("/")
    require(len(parts) <= 64 and len(name) <= 1024 and all(
        p and p not in {".", ".."} and not p.endswith((" ", "."))
        and len(p.encode()) <= 255 and not re.search(r'[\x00-\x1f\x7f\\:]', p)
        and not PRIVATE.fullmatch(p) for p in parts), "unsafe or private path")
    return parts


def index(archive, modules):
    entries = {}
    seen = set()
    total = 0
    require(0 < len(archive.infolist()) <= (5000 if modules else 20000), "invalid entry count")
    for info in archive.infolist():
        name = info.filename.removesuffix("/")
        safe_path(name)
        require(info.orig_filename == info.filename and name.casefold() not in seen, "ambiguous ZIP path")
        seen.add(name.casefold())
        kind = stat.S_IFMT(info.external_attr >> 16)
        require(kind in (0, stat.S_IFDIR if info.is_dir() else stat.S_IFREG)
                and not info.flag_bits & 1 and info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED),
                "unsupported ZIP entry")
        if info.is_dir():
            require(not info.file_size, "invalid directory")
            continue
        total += info.file_size
        require(info.file_size <= (4 if modules else 32) * MIB
                and total <= (64 if modules else 512) * MIB, "unpacked data exceeds limit")
        entries[name] = info
    require(entries, "empty archive")
    if modules:
        prefix = "modules/" if all(p.startswith("modules/") for p in entries) else ""
    else:
        prefix = "" if "package.json" in entries else next(iter(entries)).split("/")[0] + "/"
    require(all(p.startswith(prefix) for p in entries), "inconsistent archive root")
    return {p[len(prefix):]: info for p, info in entries.items()}


def parse_json(data):
    def unique(pairs):
        require(len(dict(pairs)) == len(pairs), "duplicate JSON property")
        return dict(pairs)

    value = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    require(isinstance(value, dict), "expected JSON object")
    return value


def check_declaration(value):
    if isinstance(value, dict):
        for name, child in value.items():
            if SENSITIVE_FIELD.fullmatch(name.replace("_", "").replace("-", "")):
                require(not isinstance(child, str) or not child, "secret in module metadata")
            check_declaration(child)
    elif isinstance(value, list):
        for child in value:
            check_declaration(child)
    elif isinstance(value, str):
        require(not PRIVATE_CONTENT.search(value.encode()), "private key in module metadata")


def unpack_core(archive, dest, version):
    entries = index(archive, False)
    require(ROOT_FILES <= entries.keys(), "missing Core build files")
    for root, name in {"": "@bonni/core-x", **WORKSPACES}.items():
        path = f"{root}/package.json" if root else "package.json"
        require(path in entries and entries[path].file_size < MIB, "missing workspace metadata")
        package = parse_json(archive.read(entries[path]))
        require(package.get("name") == name and package.get("version") == version, "wrong package or version")

    expected = {}
    if "SHA256SUMS" in entries:
        require(entries["SHA256SUMS"].file_size <= 8 * MIB, "oversized checksum list")
        for line in archive.read(entries.pop("SHA256SUMS")).decode("utf-8").splitlines():
            match = re.fullmatch(r"([0-9a-f]{64}) [ *](.+)", line)
            require(match and match[2] not in expected, "invalid checksum list")
            expected[match[2]] = match[1]
        require(entries.keys() == expected.keys(), "checksum inventory mismatch")

    for name, info in entries.items():
        require(not name.startswith(("modules/", "apps/modules/", "app/", "addon/", "add-on/", "addons/"))
                and "node_modules" not in name.split("/"), "unexpected site packages")
        data = archive.read(info)
        require(not PRIVATE_CONTENT.search(data), "private content")
        if expected:
            require(hashlib.sha256(data).hexdigest() == expected[name], "checksum mismatch")
        if name.startswith(GENERATED) or name.endswith((".tsbuildinfo", "/.env.example", ".pyc")):
            continue
        if name in ROOT_FILES or name.startswith(("tests/", "tools/", *(p + "/" for p in WORKSPACES))):
            put(dest / name, data)


def put(target, data):
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as stream:
        stream.write(data)
    target.chmod(0o644)


def unpack_modules(archive, dest):
    groups = {}
    for name, info in index(archive, True).items():
        parts = name.split("/")
        require(len(parts) >= 3 and parts[0] in {"app", "apps", "addon", "addons", "add-on"}
                and re.fullmatch(r"[a-z0-9][a-z0-9.-]{0,159}", parts[1])
                and all(not p.startswith(".") for p in parts), "unexpected module path")
        groups.setdefault("/".join(parts[:2]), {})["/".join(parts[2:])] = info

    keys = set()
    for folder, entries in groups.items():
        manifest = "module.manifest.json"
        require(manifest in entries and entries[manifest].file_size <= 256 * 1024, "missing module manifest")
        document = parse_json(archive.read(entries[manifest]))
        key = document.get("key") or document.get("id")
        kind = "app" if folder.startswith("app") else "addon"
        require(isinstance(key, str) and key.startswith(kind + ".") and key not in keys, "wrong module identity")
        keys.add(key)
        frontend = document.get("frontend") or {}
        contract = frontend.get("rpcContract")
        allowed = {manifest}
        if isinstance(contract, str):
            contract = contract.removeprefix("./")
            safe_path(contract)
            require(contract.endswith(".json") and contract in entries and contract != manifest, "missing RPC contract")
            allowed.add(contract)
        source = (document.get("prisma") or {}).get("source")
        if source:
            source = source.removeprefix("./").removesuffix("/")
            safe_path(source)
            require(any(n.endswith(".prisma") and (n == source or n.startswith(source + "/"))
                        for n in entries), "missing Prisma source")
        for relative, info in entries.items():
            raw = archive.read(info)
            require(not PRIVATE_CONTENT.search(raw), "private content")
            if relative in allowed:
                require(len(raw) <= 256 * 1024, "oversized module metadata")
                value = parse_json(raw)
                if relative != manifest:
                    require(value.get("schemaVersion") == "bonni.module-rpc/v1"
                            and value.get("moduleId") == key, "wrong RPC identity")
                check_declaration(value)
            else:
                require(source and relative.endswith(".prisma")
                        and (relative == source or relative.startswith(source + "/")), "unexpected module input")
                require(not re.search(r"\b(?:generator|datasource)\s+\w+\s*\{", raw.decode("utf-8")),
                        "module may only provide schema fragments")
            put(dest / folder / relative, raw)


def extract(source, version, destination, modules=None):
    require(re.fullmatch(r"\d+\.\d+\.\d+(?:-x-DEV\d+)?", version), "invalid version")
    require(not destination.exists() and not destination.is_symlink(), "destination exists")
    require(source.stat().st_size <= 200 * MIB, "oversized source")
    with tempfile.TemporaryDirectory(dir=destination.parent) as temp:
        stage = Path(temp) / "source"
        with zipfile.ZipFile(source) as archive:
            unpack_core(archive, stage, version)
        if modules is not None:
            require(modules.stat().st_size <= 32 * MIB, "oversized module archive")
            with zipfile.ZipFile(modules) as archive:
                unpack_modules(archive, stage / "modules")
        stage.rename(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("version")
    parser.add_argument("destination", type=Path)
    parser.add_argument("modules", nargs="?", type=Path)
    try:
        extract(**vars(parser.parse_args()))
    except (ValueError, OSError, TypeError, AttributeError, RecursionError, zipfile.BadZipFile, RuntimeError):
        # Do not publish site paths, declarations or ZIP contents in public logs.
        parser.exit(1, "Invalid Bonni Core x source or module archive.\n")
