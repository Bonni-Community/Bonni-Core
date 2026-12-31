#!/usr/bin/env bash
# Read-only diagnostics for a failed disposable GitHub runner. This grants no
# sandbox permission and never substitutes for the mandatory acceptance suite.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux && ${RUNNER_ARCH:-} == X64 && $EUID != 0 ]] || exit 1
[[ $# == 1 && ( $1 == ci-output/pr-logs/addon-host-denials.log || $1 == ci-output/logs/addon-host-denials.log ) ]] || exit 1
umask 077
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
status=0
sudo -n journalctl -k --since '10 minutes ago' --no-pager -o cat > "$work/kernel.log" 2> "$work/journal-error.log" || status=$?
python3 - "$work/kernel.log" "$status" <<'PY' | tee "$1"
import json,re,sys
from pathlib import Path
status=int(sys.argv[2])
records=[]
fields=['operation','class','info','error','profile','name','flags','fstype','srcname','requested_mask','denied_mask']
for line in Path(sys.argv[1]).read_text(errors='replace').splitlines():
    if 'apparmor="DENIED"' not in line or 'profile="bonni-core-addons-v1"' not in line:
        continue
    found=dict((m.group(1),m.group(2) if m.group(2) is not None else m.group(3)) for m in re.finditer(r'([a-z_]+)=(?:"([^"]*)"|(\S+))',line))
    records.append({key:re.sub(r'[\x00-\x1f\x7f]','?',found[key])[:1024] for key in fields if key in found})
print(json.dumps({'schema':'bonni.ci-addon-host-denials/v1','readOnly':True,'journalAvailable':status==0,
    'matchingDeniedRecords':len(records),'retainedLastRecords':records[-40:],
    'diagnosticOnly':True,'acceptanceProven':False},ensure_ascii=True))
PY
