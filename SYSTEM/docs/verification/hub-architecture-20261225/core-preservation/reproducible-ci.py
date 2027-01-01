#!/usr/bin/env python3
"""Reproduce the final Core lockfile offline in a private, disposable install."""

import hashlib
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile


HERE = pathlib.Path(__file__).resolve().parent
ROOT = pathlib.Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else HERE.parent.parent / "bonni-core"
LOG = HERE / "reproducible-ci.log"
REPORT = HERE / "reproducible-ci.json"
COMMAND = ["npm", "ci", "--offline", "--no-audit", "--no-fund"]


def sha256(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


package = json.loads((ROOT / "package.json").read_text())
lock = json.loads((ROOT / "package-lock.json").read_text())
workspaces = package["workspaces"]
inputs = {pathlib.Path("package.json"), pathlib.Path("package-lock.json")}
package_files = [pathlib.Path("package.json"), *(pathlib.Path(workspace) / "package.json" for workspace in workspaces)]
inputs.update(package_files)


def add_local_reference(value, relative_to):
    if not isinstance(value, str) or not value.startswith("file:"):
        return
    source = (relative_to / value[5:]).resolve()
    relative = source.relative_to(ROOT)
    if source.is_file():
        inputs.add(relative)
    elif source.is_dir():
        inputs.update(file.relative_to(ROOT) for file in source.rglob("*") if file.is_file())
    else:
        raise FileNotFoundError(source)


def scan_package_values(value, relative_to):
    if isinstance(value, dict):
        for nested in value.values():
            scan_package_values(nested, relative_to)
    elif isinstance(value, list):
        for nested in value:
            scan_package_values(nested, relative_to)
    else:
        add_local_reference(value, relative_to)


for file in package_files:
    scan_package_values(json.loads((ROOT / file).read_text()), (ROOT / file).parent)
for entry in lock["packages"].values():
    add_local_reference(entry.get("resolved"), ROOT)
inputs.update(file.relative_to(ROOT) for file in (ROOT / "vendor/hub").glob("*.tgz"))
manifest = [{"path": file.as_posix(), "bytes": (ROOT / file).stat().st_size, "sha256": sha256(ROOT / file)} for file in sorted(inputs)]
result = {"schema": "bonni.hub-architecture-reproducible-ci/v1", "command": COMMAND, "networkMode": "npm offline; cached public packages only", "workspaceBuildRun": False, "inputs": manifest}

temporary = None
try:
    with tempfile.TemporaryDirectory(prefix="bonni-core-reproducible-ci-") as temporary_name:
        temporary = pathlib.Path(temporary_name)
        for file in inputs:
            destination = temporary / file
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / file, destination)
        scripts_config = subprocess.run(["npm", "config", "get", "ignore-scripts"], cwd=temporary, capture_output=True, text=True, check=True).stdout.strip()
        result["ignoreScripts"] = scripts_config
        if scripts_config != "false":
            raise RuntimeError("Normal installation scripts are required; npm ignore-scripts is not false")
        with LOG.open("wb") as log:
            completed = subprocess.run(COMMAND, cwd=temporary, stdout=log, stderr=subprocess.STDOUT)
        result["exitCode"] = completed.returncode
        result["installScriptsPolicyWarning"] = "install scripts not yet covered by allowScripts" in LOG.read_text()
        result["installScriptsPolicyChanged"] = False
        result["installScriptsPolicyNote"] = "Normal npm ci command with ignore-scripts=false; any existing npm allowScripts warnings remain in the full log. No script-policy approval or override was introduced."
        result["installedInputFilesUnchanged"] = all(sha256(temporary / row["path"]) == row["sha256"] for row in manifest)
        if completed.returncode == 0:
            probe = r'''
import assert from 'node:assert/strict';
import {readFileSync, realpathSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as hub from '@bonni/hub-contracts';
const hubEntry=fileURLToPath(import.meta.resolve('@bonni/hub-contracts'));
const hubPackage=JSON.parse(readFileSync(join(dirname(hubEntry),'package.json'),'utf8'));
assert.equal(hubPackage.name,'@bonni/hub-contracts');
assert.equal(hubPackage.version,'0.1.0');
assert.equal(typeof hub.createHubPortClient,'function');
assert.equal(typeof hub.parseHubInput,'function');
assert.equal(typeof hub.parseHubOutput,'function');
assert.equal(typeof hub.createHubOpenApiDocument,'function');
const protocols=Object.fromEntries(Object.entries(hub.hubPortContracts).map(([name,value])=>[name,value.contractVersion]));
assert.deepEqual(protocols,{products:'hub.products/v2',tree:'hub.tree/v1',inventory:'hub.inventory/v1'});
const sdk=JSON.parse(readFileSync('node_modules/@bonni/sdk/package.json','utf8'));
const contracts=JSON.parse(readFileSync('node_modules/@bonni/core-contracts/package.json','utf8'));
assert.equal(sdk.dependencies['@bonni/hub-contracts'],'0.1.0');
assert.equal(contracts.dependencies['@bonni/hub-contracts'],'0.1.0');
assert.equal(realpathSync('node_modules/@bonni/sdk'),realpathSync('packages/sdk'));
assert.equal(realpathSync('node_modules/@bonni/core-contracts'),realpathSync('packages/contracts'));
console.log(JSON.stringify({hubPackage:{name:hubPackage.name,version:hubPackage.version,exports:hubPackage.exports},protocols,exportsVerified:['createHubPortClient','parseHubInput','parseHubOutput','createHubOpenApiDocument'],sdkDependency:sdk.dependencies['@bonni/hub-contracts'],coreContractsDependency:contracts.dependencies['@bonni/hub-contracts'],sdkWorkspaceLinked:true,coreContractsWorkspaceLinked:true,coreSdkRuntimeImportAttempted:false,reason:'The fresh install has package metadata only; Core workspaces require a separate build. Runtime cleanup-marker compatibility was checked with the actual final built SDK in the contract tests.'}));
'''
            checked = subprocess.run(["node", "--input-type=module", "-e", probe], cwd=temporary, capture_output=True, text=True)
            (HERE / "reproducible-ci-exports.log").write_text(checked.stdout + checked.stderr)
            result["exportsProbeExitCode"] = checked.returncode
            if checked.returncode == 0:
                result["installedContractVerification"] = json.loads(checked.stdout)
            else:
                result["verificationError"] = "Installed contract export or metadata probe failed; see reproducible-ci-exports.log"
except Exception as error:
    result["error"] = str(error)
finally:
    result["temporaryDirectoryRemoved"] = temporary is not None and not temporary.exists()
    result["sourceInputsUnchanged"] = all(sha256(ROOT / row["path"]) == row["sha256"] for row in manifest)
    result["passed"] = result.get("exitCode") == 0 and result.get("exportsProbeExitCode") == 0 and result.get("installedInputFilesUnchanged") and result["sourceInputsUnchanged"] and result["temporaryDirectoryRemoved"]
    REPORT.write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps({key: value for key, value in result.items() if key != "inputs"}, indent=2))
sys.exit(0 if result["passed"] else 1)
