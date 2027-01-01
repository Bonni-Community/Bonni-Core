#!/usr/bin/env bash
# Portable control-flow tests only. No Docker daemon, BuildKit, registry or kernel test.
set -euo pipefail
script_directory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
case "$#" in
  0) smoke_script="$script_directory/../../deploy/core-x/smoke.sh" ;;
  2) [[ "$1" == --smoke-script ]] || { printf 'Usage: %s [--smoke-script PATH]\n' "$0" >&2; exit 64; }; smoke_script=$2 ;;
  *) printf 'Usage: %s [--smoke-script PATH]\n' "$0" >&2; exit 64 ;;
esac
python3 - "$smoke_script" "$script_directory/$(basename -- "${BASH_SOURCE[0]}")" <<'PY'
import hashlib,json,os,subprocess,sys,tempfile
from pathlib import Path
source=Path(sys.argv[1]).resolve(strict=True)
test_script=Path(sys.argv[2]).resolve(strict=True)
before=source.read_bytes()
# A local old HEAD is useful before the fix commit. Later shallow checkouts
# need no historic object: vary just the build argument as a negative control.
repo=source.parents[2]
baseline_result=subprocess.run(['git','-C',str(repo),'show','HEAD:deploy/core-x/smoke.sh'],capture_output=True,check=False)
if baseline_result.returncode==0 and b'--build-arg "IMAGE=$signed_image"' in baseline_result.stdout:
 baseline_bytes=baseline_result.stdout;baseline_kind='local-git-head'
else:
 current=b'--build-arg "IMAGE=$mutation_base_image"'
 assert before.count(current)==1,'current mutation build must use exactly one local base-tag argument'
 baseline_bytes=before.replace(current,b'--build-arg "IMAGE=$signed_image"')
 baseline_kind='counterfactual-current-build-argument'
expected='sha256:'+'a'*64
foreign='sha256:'+'b'*64
mock=r'''#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
p=Path(os.environ['SMOKE_FIX_STATE']);s=json.loads(p.read_text());a=sys.argv[1:];s['calls'].append(a)
expected='sha256:'+'a'*64;foreign='sha256:'+'b'*64;mutated='sha256:'+'d'*64
rc=0;out='';err=''
def save():p.write_text(json.dumps(s))
def die(message):
 s['mockAssertion']=message;save();print(message,file=sys.stderr);sys.exit(97)
if a[:2]==['image','inspect']:
 image=a[-1];fmt=a[a.index('--format')+1] if '--format' in a else None
 if image.startswith('bonni-smoke-base:'):
  s['base']=image
  if s['scenario'] in ('collision','same-id-collision') and image not in s['images']:
   s['images'][image]=foreign if s['scenario']=='collision' else expected
 if image not in s['images']:rc=1
 elif fmt=='{{.Id}}':out=s['images'][image]
 elif fmt=='{{.Os}}/{{.Architecture}}':out='linux/amd64'
 elif fmt=='{{range .RepoTags}}{{println .}}{{end}}':out='\n'.join(k for k,v in s['images'].items() if v==expected and not k.startswith('sha256:'))
 elif fmt is None:out='[{}]'
 else:die('unexpected image inspect format '+str(fmt))
elif a[:1]==['tag']:
 if len(a)!=3 or a[1]!=expected or not a[2].startswith('bonni-smoke-base:'):die('tagging may use only expected immutable source and owned local base name')
 if a[2] in s['images']:die('attempted to overwrite an existing base tag')
 if s['scenario']=='tag-failure':rc=1
 else:s['images'][a[2]]=foreign if s['scenario']=='changed-before-build' else expected
elif a[:1]==['build']:
 if '--network=none' not in a or '--pull=false' not in a:die('offline build flags lost')
 base=a[a.index('--build-arg')+1].removeprefix('IMAGE=');s['buildBase']=base
 if base.startswith('sha256:'):
  s['bareIdFrom']=True;rc=1;err='synthetic local-builder mock refuses bare image ID as FROM repository'
 else:
  if base!=s.get('base') or s['images'].get(base)!=expected:die('build did not receive exact inspected local base tag')
  dockerfile=(Path(a[-1])/'Dockerfile').read_text()
  if 'FROM ${IMAGE}' not in dockerfile or 'synthetic integrity drift' not in dockerfile or 'USER 1000:1000' not in dockerfile:die('real mutation Dockerfile changed')
  tag=a[a.index('-t')+1];s['images'][tag]=mutated;s['mutated']=tag
  if s['scenario']=='build-failure':rc=1
  elif s['scenario']=='changed-during-build':s['images'][base]=foreign
  elif s['scenario']=='removed-during-build':s['images'].pop(base)
  elif s['scenario']=='original-tag-removed':s['images'].pop('signed:fixture')
elif a[:2]==['image','rm']:
 image=a[-1]
 if image.startswith('bonni-smoke-base:'):
  if s['images'].get(image)!=expected:die('cleanup attempted to remove a foreign base tag')
  if not any(k!=image and not k.startswith('sha256:') and v==expected for k,v in s['images'].items()):die('cleanup would remove the last tag of the original image')
  if s['scenario']=='cleanup-rm-failure':rc=1
  else:s['images'].pop(image);s['baseRemoved']=True
 elif image.startswith('bonni-smoke-mutated:'):s['images'].pop(image,None)
 else:die('cleanup touched original or foreign image')
elif a[:1]==['run']:
 image=a[-2]
 if a[-1]!='verify':die('unexpected docker run')
 if image==expected:out='verified'
 elif image=='unsigned:fixture':rc=1;out='INTEGRITY_MANIFEST_MISSING';s['unsignedRejected']=True
 elif image==s.get('mutated'):
  s['mutationVerified']=True
  if s['scenario']=='mutation-accepted':out='unexpectedly accepted'
  else:rc=1;out='INTEGRITY_MISMATCH';s['mutationRejected']=True
 else:die('unexpected image verified '+image)
elif a[:1]==['compose']:
 if s['scenario']!='baseline':
  project=Path(a[a.index('--project-directory')+1]);policy=str((project/'addon-isolation/seccomp-amd64.json').resolve())
  if os.environ.get('BONNI_ADDON_SECCOMP_FILE')!=policy:die('caller policy override was not replaced by physical included project policy')
  s['callerPolicyOverrideIgnored']=True
 if 'config' in a:out='{}'
 elif 'port' in a:out='127.0.0.1:8080'
else:die('unexpected Docker command '+repr(a))
save()
if out:print(out)
if err:print(err,file=sys.stderr)
sys.exit(rc)
'''
checks=[]
with tempfile.TemporaryDirectory(prefix='bonni-smoke-buildkit-control-flow-') as tmp:
 t=Path(tmp);tree=t/'tree';script=tree/'deploy/core-x/smoke.sh';script.parent.mkdir(parents=True);script.write_bytes(before)
 subprocess.run(['bash','-n',str(script)],check=True)
 assert source.read_bytes()==before
 policy=script.parent/'addon-isolation';policy.mkdir()
 (policy/'local-daemon.sh').write_text('BONNI_DOCKER_ENDPOINT=unix:///synthetic/never-connected.sock\n')
 (policy/'host-policy.sh').write_text('#!/usr/bin/env bash\nexit 0\n')
 (policy/'platform.sh').write_bytes((source.parent/'addon-isolation/platform.sh').read_bytes())
 for name in ('compose.yaml','nginx.conf','smoke-probe.mjs'):(script.parent/name).write_text('synthetic test dependency\n')
 (policy/'compose-abi4.yaml').write_text('synthetic compose overlay\n')
 bins=t/'bin';bins.mkdir();(bins/'docker').write_text(mock);(bins/'docker').chmod(0o755)
 (bins/'node').write_text('#!/usr/bin/env bash\nexit 0\n');(bins/'node').chmod(0o755)
 scenarios=['normal','collision','same-id-collision','tag-failure','changed-before-build','build-failure','changed-during-build','removed-during-build','mutation-accepted','bare-id-input','original-tag-removed','cleanup-rm-failure']
 for scenario in scenarios:
  state=t/(scenario+'.json');images={expected:expected}
  if scenario!='bare-id-input':images['signed:fixture']=expected
  state.write_text(json.dumps({'scenario':scenario,'images':images,'calls':[]}))
  env=os.environ.copy();env.update({'PATH':str(bins)+os.pathsep+env['PATH'],'SMOKE_FIX_STATE':str(state),'BONNI_ADDON_ISOLATION_ABI':'4','BONNI_ADDON_SECCOMP_FILE':'/foreign/caller/seccomp-amd64.json','TMPDIR':str(t)})
  signed=expected if scenario=='bare-id-input' else 'signed:fixture'
  p=subprocess.run(['bash',str(script),signed,'database:fixture','proxy:fixture','unsigned:fixture'],env=env,capture_output=True,text=True)
  s=json.loads(state.read_text());assert 'mockAssertion' not in s,(scenario,s.get('mockAssertion'),p.stderr)
  assert s.get('callerPolicyOverrideIgnored'),(scenario,'actual exported policy path not observed')
  calls=s['calls'];tags=[c for c in calls if c[:1]==['tag']];builds=[c for c in calls if c[:1]==['build']]
  assert all(c[:1] not in (['push'],['pull'],['login']) for c in calls),(scenario,'registry command')
  assert s['images'].get(expected)==expected,(scenario,'original image removed')
  if scenario not in ('bare-id-input','original-tag-removed'):assert s['images']['signed:fixture']==expected,(scenario,'production tag changed')
  if scenario in ('normal','bare-id-input','original-tag-removed','cleanup-rm-failure'):
   if scenario=='normal':assert p.returncode==0,(scenario,p.stderr)
   elif scenario in ('bare-id-input','original-tag-removed'):assert p.returncode!=0 and 'retained the last tag' in p.stderr,(scenario,p.stderr)
   else:assert p.returncode!=0 and 'cleanup did not complete' in p.stderr,(scenario,p.stderr)
   assert len(tags)==1 and len(builds)==1 and not s.get('bareIdFrom'),scenario
   assert s.get('unsignedRejected') and s.get('mutationRejected'),scenario
   assert 'Signed-container installation smoke passed' in p.stdout,scenario
   if scenario=='normal':assert s.get('baseRemoved') and s['base'] not in s['images'],scenario
   else:assert not s.get('baseRemoved') and s['images'][s['base']]==expected,scenario
  else:
   assert p.returncode!=0,(scenario,'unexpected success')
   if scenario in ('collision','same-id-collision'):
    assert not tags and not builds and not s.get('baseRemoved'),scenario
    assert s['images'][s['base']]==(foreign if scenario=='collision' else expected),scenario
   elif scenario in ('tag-failure','changed-before-build'):
    assert len(tags)==1 and not builds and not s.get('baseRemoved'),scenario
   else:
    assert len(tags)==1 and len(builds)==1,scenario
    if scenario in ('changed-during-build','removed-during-build'):
     assert not s.get('baseRemoved') and not s.get('mutationVerified'),scenario
     if scenario=='changed-during-build':assert s['images'][s['base']]==foreign,scenario
    else:assert s.get('baseRemoved'),scenario
  checks.append(scenario)
 # The local old HEAD (or one-line argument negative control) reaches the
 # mock builder with bare sha256 FROM input. No real BuildKit is executed.
 # Run the explicit negative baseline with the same mock dependencies.
 baseline=script.parent/'baseline-smoke.sh';baseline.write_bytes(baseline_bytes)
 state=t/'baseline.json';state.write_text(json.dumps({'scenario':'baseline','images':{expected:expected,'signed:fixture':expected},'calls':[]}))
 env=os.environ.copy();env.update({'PATH':str(bins)+os.pathsep+env['PATH'],'SMOKE_FIX_STATE':str(state),'BONNI_ADDON_ISOLATION_ABI':'4','BONNI_ADDON_SECCOMP_FILE':'/foreign/caller/seccomp-amd64.json','TMPDIR':str(t)})
 p=subprocess.run(['bash',str(baseline),'signed:fixture','database:fixture','proxy:fixture','unsigned:fixture'],env=env,capture_output=True,text=True)
 s=json.loads(state.read_text());assert p.returncode!=0 and s.get('bareIdFrom') and not s.get('mockAssertion')
 checks.append('baseline-bare-ID-FROM-observed' if baseline_kind=='local-git-head' else 'counterfactual-bare-ID-FROM-observed')
assert source.read_bytes()==before,'repository source changed'
print(json.dumps({'schema':'bonni.smoke-buildkit-portable-tests/v1','ok':True,'passed':len(checks),'failed':0,'dockerExecuted':False,'buildkitExecuted':False,'registryOperations':0,'repositoryPatchApplied':False,'sourceSha256':hashlib.sha256(before).hexdigest(),'testScriptSha256':hashlib.sha256(test_script.read_bytes()).hexdigest(),'baselineKind':baseline_kind,'baselineSourceSha256':hashlib.sha256(baseline_bytes).hexdigest(),'scope':'Actual current Bash flow and explicit negative control in temporary tree, mocked local Docker/compose/host-policy/probe dependencies; shell argument, identity and cleanup checks only','checks':checks},indent=2))
PY
