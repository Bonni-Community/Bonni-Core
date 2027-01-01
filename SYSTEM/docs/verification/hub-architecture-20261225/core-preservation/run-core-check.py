#!/usr/bin/env python3
"""Run one exact package script and retain evidence without editing repository reports."""

import json
import pathlib
import subprocess
import sys


HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent.parent / "bonni-core"
CHECKS = {
    "verify:port": ("verify-port", "docs/verification/porting-manifest.json"),
    "inventory": ("inventory", None),
    "types:audit": ("types-audit", "docs/verification/type-audit.json"),
    "verify:baseline": ("verify-baseline", None),
    "sync:check": ("sync-check", None),
}
name = sys.argv[1]
label, artifact_path = CHECKS[name]
artifact = ROOT / artifact_path if artifact_path else None
before = artifact.read_bytes() if artifact and artifact.exists() else None
generated = None
try:
    with (HERE / (label + ".log")).open("wb") as log:
        completed = subprocess.run(["npm", "run", name], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
    if artifact and artifact.exists():
        generated = HERE / (label + ".json")
        generated.write_bytes(artifact.read_bytes())
finally:
    if artifact:
        if before is None:
            artifact.unlink(missing_ok=True)
        else:
            artifact.write_bytes(before)
receipt = {"command": ["npm", "run", name], "cwd": "bonni-core", "exitCode": completed.returncode, "log": label + ".log", "generatedEvidence": generated.name if generated else None, "repositoryReportRestored": bool(artifact)}
(HERE / (label + "-result.json")).write_text(json.dumps(receipt, indent=2) + "\n")
print(json.dumps(receipt))
sys.exit(completed.returncode)
