#!/usr/bin/env python3
"""Compare protected Core source groups with the saved isolation baseline.

Usage: python3 verify-preservation.py [CORE_REPOSITORY] [OUTPUT_JSON]
The report is deterministic for the same repository contents and Git refs.
Ignored generated output is excluded from new-file detection. Every original
tracked file, including tracked build resources in the legacy reference, is
compared byte for byte. The intentionally changed root lockfile is recorded
separately and is never claimed to be preserved.
"""

import hashlib
import json
import os
import pathlib
import stat
import subprocess
import sys


BASE = "c83362d2156aa169f3baed7df6bd5a67e8fe3dee"
HERE = pathlib.Path(__file__).resolve().parent
ROOT = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE.parent.parent / "bonni-core"
OUTPUT = pathlib.Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else HERE / "preservation.json"


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def text_git(*args):
    return git(*args).decode().strip()


def sha256(value):
    return hashlib.sha256(value).hexdigest()


def in_active(path):
    return path.startswith(("apps/", "packages/"))


def named_schema(path):
    name = pathlib.PurePosixPath(path).name
    return in_active(path) and ("/schemas/" in path or ".schema." in name or ".schemas." in name or name.endswith(".prisma"))


def database_migration(path):
    return in_active(path) and ("/migrations/" in path or "/migration/" in path)


GROUPS = {
    "frontend": ("All original tracked frontend files", lambda path: path.startswith("apps/frontend/")),
    "prisma": ("Prisma schema fragments and configuration", lambda path: path.startswith("apps/backend/prisma/")),
    "activeNamedSchemas": ("Active named schema files and schema directories; includes Prisma, excludes inline schemas in edited API contracts", named_schema),
    "databaseMigrations": ("Active migration directories, including apps/backend/ops/migrations", database_migration),
    "legacyTypeScriptReference": ("Complete immutable migration/typescript source reference", lambda path: path.startswith("migration/typescript/")),
    "historicalVerificationMetadata": ("Historical baseline and reviewed-main metadata remain unchanged", lambda path: path in {"docs/baseline.json", "docs/typescript-sync.json"}),
}

base_entries = {}
for entry in git("ls-tree", "-rz", BASE).split(b"\0"):
    if not entry:
        continue
    header, encoded_path = entry.split(b"\t", 1)
    mode, kind, oid = header.decode().split()
    base_entries[encoded_path.decode()] = {"mode": mode, "kind": kind, "oid": oid}

current_paths = set(path.decode() for path in git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split(b"\0") if path)
groups = {}
all_preserved = True

for name, (description, selector) in GROUPS.items():
    originals = sorted(path for path in base_entries if selector(path))
    additions = sorted(path for path in current_paths if selector(path) and path not in base_entries)
    manifest = []
    failures = []
    for path in originals:
        expected = base_entries[path]
        file = ROOT / path
        try:
            details = file.lstat()
            if stat.S_ISLNK(details.st_mode):
                content = os.fsencode(os.readlink(file))
                mode = "120000"
            elif stat.S_ISREG(details.st_mode):
                content = file.read_bytes()
                mode = "100755" if details.st_mode & stat.S_IXUSR else "100644"
            else:
                failures.append({"path": path, "reason": "not a regular file or symlink"})
                continue
            actual_oid = hashlib.sha1(b"blob " + str(len(content)).encode() + b"\0" + content).hexdigest()
            identical = expected["kind"] == "blob" and actual_oid == expected["oid"] and mode == expected["mode"]
            manifest.append({"path": path, "bytes": len(content), "sha256": sha256(content), "baseBlob": expected["oid"], "actualBlob": actual_oid, "mode": mode, "identical": identical})
            if not identical:
                failures.append({"path": path, "reason": "content, mode or entry type changed", "expected": expected, "actualBlob": actual_oid, "actualMode": mode})
        except FileNotFoundError:
            failures.append({"path": path, "reason": "missing"})
    preserved = not failures and not additions
    all_preserved = all_preserved and preserved
    groups[name] = {"description": description, "originalFiles": len(originals), "checkedFiles": len(manifest), "byteAndModeIdentical": not failures, "noNonignoredAdditions": not additions, "preserved": preserved, "additions": additions, "failures": failures, "manifestSha256": sha256(json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()), "manifest": manifest}

lock_before = git("show", BASE + ":package-lock.json")
lock_after = (ROOT / "package-lock.json").read_bytes()
main_commit = text_git("rev-parse", "--verify", "refs/heads/main^{commit}")
historical_baseline = json.loads((ROOT / "docs/baseline.json").read_text())
historical_sync = json.loads((ROOT / "docs/typescript-sync.json").read_text())
missing_history = []
for revision in [historical_baseline["commit"], historical_sync["reviewedMainCommit"]]:
    check = subprocess.run(["git", "cat-file", "-e", revision + "^{commit}"], cwd=ROOT, capture_output=True)
    if check.returncode:
        missing_history.append(revision)

report = {
    "schema": "bonni.hub-architecture-core-preservation/v1",
    "baseCommit": BASE,
    "baseTree": text_git("rev-parse", BASE + "^{tree}"),
    "workingHead": text_git("rev-parse", "HEAD"),
    "scope": "Original tracked files plus tracked/nonignored additions in selected source groups; ignored generated additions excluded",
    "allSelectedGroupsPreserved": all_preserved,
    "groups": groups,
    "intentionalDependencyLockChange": {"path": "package-lock.json", "preservationClaim": False, "changed": lock_before != lock_after, "baseSha256": sha256(lock_before), "currentSha256": sha256(lock_after), "reason": "Versioned Hub contracts and local vendor dependencies added for the authorized architecture migration"},
    "localMain": {"present": True, "commit": main_commit},
    "historicalVerificationLimitation": {"missingCommits": missing_history, "metadataPreservedAgainstBase": groups["historicalVerificationMetadata"]["preserved"], "networkRecoveryAttempted": False, "note": "Historical verify:baseline/sync:check references remain unchanged. This source-preservation proof uses the available saved isolation baseline, not missing historical commits."},
}
OUTPUT.parent.mkdir(parents=True, exist_ok=True)
OUTPUT.write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps({"output": str(OUTPUT), "allSelectedGroupsPreserved": all_preserved, "groups": {name: {key: value for key, value in group.items() if key != "manifest"} for name, group in groups.items()}, "intentionalDependencyLockChange": report["intentionalDependencyLockChange"], "localMain": report["localMain"], "historicalVerificationLimitation": report["historicalVerificationLimitation"]}, indent=2))
sys.exit(0 if all_preserved else 1)
