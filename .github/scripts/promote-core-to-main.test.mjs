import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promoteCoreToMain, REPOSITORY, PRODUCT_POLICY_FILE, PUBLICATION_RECORD_FILE, README_START, README_END, strictJson, compareVersions, gitBlobHash, gitTreeHash } from './promote-core-to-main.mjs';
const copy = v => structuredClone(v), hash = v => createHash('sha256').update(v).digest('hex');
const source0 = 'b'.repeat(40), initialMain = 'a'.repeat(40), publicationId = '53186292808';
const requestId = '11111111-2222-4333-8444-555555555555';
const policyTemplate = { schema: 'bonni.main-publication-product/v1', repository: REPOSITORY, name: 'Bonni Core', shortDescription: 'Verbindet Apps und Add-ons zu einer gemeinsamen Arbeitsumgebung. Benutzer, Berechtigungen und der Bonni-Desktop werden zentral bereitgestellt.', keywords: ['Anmeldung', 'Benutzer', 'Rechte', 'Desktop'] };
function fixture(options = {}) {
  const trees = new Map(), blobs = new Map(), commits = new Map(), calls = [], writes = [];
  const state = { main: initialMain, graphCalls: [], mutatedAfterStaging: false, ...options };
  function putBlob(value) { const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value), sha = gitBlobHash(bytes); blobs.set(sha, bytes); return sha; }
  function putTree(entries) { const rows = entries.map(({path,mode,type,sha}) => ({path,mode,type,sha})), sha = gitTreeHash(rows); trees.set(sha, rows); return sha; }
  function subtree(files) {
    const nodes = { children: new Map() };
    for (const [name, value] of Object.entries(files)) { let node = nodes; const parts = name.split('/'); for (const part of parts.slice(0, -1)) { if (!node.children.has(part)) node.children.set(part, { children: new Map() }); node = node.children.get(part); } node.children.set(parts.at(-1), typeof value === 'string' ? { bytes: value, mode: '100644' } : value); }
    function make(node) { return putTree([...node.children].map(([path, value]) => value.children ? { path, type: 'tree', mode: '040000', sha: make(value) } : { path, type: 'blob', mode: value.mode ?? '100644', sha: putBlob(value.bytes) })); }
    return make(nodes);
  }
  function getEntry(root, path) { let entry; for (const part of path.split('/')) { entry = trees.get(root)?.find(row => row.path === part); if (!entry) return null; root = entry.sha; } return entry; }
  function readAt(commit, path) { const e = getEntry(commits.get(commit).tree.sha, path); return e ? blobs.get(e.sha)?.toString() : null; }
  const legacyTree = subtree({ 'backend/old.js': 'old core\n', 'frontend/index.html': 'old frontend\n' });
  const policy = { ...policyTemplate, bootstrapSystemTree: legacyTree };
  const initialFiles = { [PRODUCT_POLICY_FILE]: JSON.stringify(policy), '.github/workflows/core-release-to-main.yml': 'trusted main listener\n', '.github/workflows/core-delegated-publish.yml': 'registered producer\n', '.github/scripts/promote-core-to-main.mjs': 'trusted helper placeholder\n', 'LICENSE.md': 'license stays\n', 'AGENTS.md': 'main release policy\n' };
  if (options.readme !== undefined) initialFiles['README.md'] = options.readme;
  const initialTree = subtree(initialFiles), rootRows = trees.get(initialTree);
  const mainTree = putTree([...rootRows, {path:'SYSTEM',mode:'040000',type:'tree',sha:legacyTree}]);
  commits.set(initialMain, {sha:initialMain,tree:{sha:mainTree},parents:[]});
  function setCandidate(version = '0.1.24', sourceCommit = source0, extra = {}) {
    const plan = {schema:'bonni.core-publication-plan/v1',version,sourceVersion:version,releaseNotes: extra.notes ?? 'Bonni Core '+version+'\n\nEigene Änderungen bleiben erhalten.',platforms:extra.platforms ?? ['linux/amd64']};
    const sourceTree = subtree({'package.json':JSON.stringify({name:'@bonni/core-x',version}), 'apps/backend/start.sh': {bytes:'#!/bin/sh\nexit 0\n',mode:'100755'},'packages/sdk/index.ts':'export const value = 1;\n', '.release/core-x/PUBLICATION.json':JSON.stringify(plan), 'docs/README.md':'Core docs\n', ...(extra.releaseDoc === false ? {} : {['docs/RELEASE-'+version+'.md']:'Release docs\n'}), '.github/workflows/core-delegated-publish.yml':extra.sourceWorkflow ?? 'registered producer\n', 'README.md':'Source README must not execute.\n'});
    commits.set(sourceCommit,{sha:sourceCommit,tree:{sha:sourceTree},parents:[{sha:extra.parent ?? source0}]});
    const runId = extra.runId ?? publicationId;
    state.claim={version,sourceCommit,sourceInventorySha256:'c'.repeat(64),requestId,runId,runAttempt:'1'};
    state.run={id:Number(runId),run_attempt:1,repository:{full_name:REPOSITORY},head_repository:{full_name:REPOSITORY},status:'completed',conclusion:'success',path:'.github/workflows/core-delegated-publish.yml',event:'workflow_dispatch',head_branch:'x',head_sha:sourceCommit,workflow_id:477033807,html_url:`https://github.com/${REPOSITORY}/actions/runs/${runId}`,display_title:`Bonni Core ${version} / ${requestId} / ${sourceCommit}`};
    const names=[`Bonni-Core-v${version}-Quellcode.zip`,`Bonni-Core-v${version}-CI-Pruefung.json`,`Bonni-Core-v${version}-Installationen.json`,...plan.platforms.map(p=>`64-Bit-Bonni-Core-v${version}-${p==='linux/amd64'?'AMD64':'ARM64'}.zip`)];
    state.release={id:505231423,tag_name:'v'+version,name:'Bonni Core v'+version,target_commitish:sourceCommit,draft:false,prerelease:false,html_url:`https://github.com/${REPOSITORY}/releases/tag/v${version}`,published_at:'2027-01-01T19:39:05Z',body:'<!-- bonni-core-delegated-publication/v1 -->\n<!-- bonni-core-delegated-proof:'+Buffer.from(JSON.stringify(state.claim)).toString('base64')+' -->',assets:names.map((name,i)=>({id:i+1,name,state:'uploaded',size:i+100,digest:'sha256:'+'d'.repeat(64),browser_download_url:`https://github.com/${REPOSITORY}/releases/download/v${version}/${name}`}))};
    state.plan=plan;state.sourceTree=sourceTree;
  }
  setCandidate(options.version, options.sourceCommit, options);
  const api = async (endpoint, method = 'GET', body, optional = false) => {
    calls.push({endpoint,method,body:copy(body)});
    if(method==='POST'){
      writes.push({endpoint,body:copy(body)});
      if(state.beforeStage)await state.beforeStage(endpoint,body);
      if(endpoint==='/git/blobs')return {sha:putBlob(Buffer.from(body.content,'base64'))};
      if(endpoint==='/git/trees'){const rows=[...trees.get(body.base_tree).filter(e=>!body.tree.some(n=>n.path===e.path)),...body.tree];let sha=putTree(rows);if(state.corruptStagedTree)sha='e'.repeat(40);return {sha};}
      if(endpoint==='/git/commits'){const sha=hash(JSON.stringify(body)).slice(0,40);const value={sha,tree:{sha:body.tree},parents:body.parents.map(sha=>({sha})),message:body.message};commits.set(sha,value);if(state.afterCommit)await state.afterCommit(value);return copy(value);}
      throw Error('Unexpected mutation '+endpoint);
    }
    if(endpoint==='')return {full_name:REPOSITORY,node_id:'R_REPOSITORY',default_branch:'main',archived:false,disabled:false};
    if(endpoint==='/actions/runs/'+state.claim.runId)return copy(state.run);
    if(endpoint==='/actions/workflows/477033807')return {...{id:477033807,path:'.github/workflows/core-delegated-publish.yml',name:'Bonni Core veröffentlichen',state:'active'},...state.workflowPatch};
    if(endpoint==='/releases/tags/v'+encodeURIComponent(state.claim.version))return copy(state.release);
    if(endpoint==='/git/ref/tags/v'+encodeURIComponent(state.claim.version))return {ref:'refs/tags/v'+state.claim.version,object:state.tagObject ?? {type:'commit',sha:state.claim.sourceCommit}};
    if(endpoint==='/git/ref/heads/main')return {ref:'refs/heads/main',object:{type:'commit',sha:state.main}};
    if(endpoint.startsWith('/git/commits/')){const v=commits.get(endpoint.slice(13));if(v)return copy(v);}
    if(endpoint.startsWith('/git/trees/')){const sha=endpoint.slice(11),v=trees.get(sha);if(v)return {sha,tree:copy(v),truncated:false};}
    if(endpoint.startsWith('/git/blobs/')){const sha=endpoint.slice(11),v=blobs.get(sha);if(v)return {sha,encoding:'base64',size:v.length,content:v.toString('base64')};}
    if(endpoint.startsWith('/compare/'))return {status:state.comparisonStatus ?? 'ahead',merge_base_commit:{sha:endpoint.slice(9).split('...')[0]}};
    if(endpoint.startsWith('/git/tags/')&&state.annotatedTag)return copy(state.annotatedTag);
    if(optional)return null;
    throw Error('Unexpected read '+endpoint);
  };
  const graph = async input => {state.graphCalls.push(copy(input));assert.equal(input.repositoryId,'R_REPOSITORY');assert.equal(input.refUpdates.length,1);const update=input.refUpdates[0];assert.equal(update.name,'refs/heads/main');assert.equal(update.force,false);if(state.rejectGraph||update.beforeOid!==state.main)throw Error('ref rejected');state.main=update.afterOid;if(state.loseGraphReply)throw Error('reply lost');return {};};
  const promote = extra => promoteCoreToMain({runId:state.claim.runId,policy,api,graph,...extra});
  return {state,policy,trees,blobs,commits,calls,writes,putBlob,putTree,subtree,getEntry,readAt,api,graph,promote,setCandidate};
}
function changeMainFile(f,path,content){const commit=f.commits.get(f.state.main);const parts=path.split('/');function update(root,index){const rows=f.trees.get(root),name=parts[index];const old=rows.find(e=>e.path===name);let fresh;if(index===parts.length-1)fresh={path:name,type:'blob',mode:'100644',sha:f.putBlob(content)};else fresh={...old,sha:update(old.sha,index+1)};return f.putTree([...rows.filter(e=>e.path!==name),fresh]);}const sha=hash(path+content+f.state.main).slice(0,40);f.commits.set(sha,{sha,tree:{sha:update(commit.tree.sha,0)},parents:[{sha:f.state.main}]});f.state.main=sha;}
async function rejectsBeforeWrite(mutate, code, options){const f=fixture(options);await mutate(f);await assert.rejects(f.promote(),e=>e.code===code);assert.equal(f.writes.length,0);assert.equal(f.state.graphCalls.length,0);}

test('dry run validates actual release and renders selected notes/version/Berlin date without writes',async()=>{const f=fixture();const r=await f.promote({readOnly:true});assert.equal(r.status,'ready');assert.equal(r.record.sourceTree,f.state.sourceTree);assert.match(r.readme,/1\. Januar 2027 um 20:39/u);assert.ok(r.readme.includes(f.policy.shortDescription));assert.ok(r.readme.includes(f.state.plan.releaseNotes));assert.ok(r.readme.includes('SYSTEM/docs/RELEASE-0.1.24.md'));assert.equal(f.writes.length,0);assert.equal(f.state.graphCalls.length,0);});
test('published source is exactly SYSTEM subtree, old SYSTEM files removed, all root admin bytes preserved',async()=>{const f=fixture();const before=f.commits.get(f.state.main).tree.sha;const r=await f.promote();assert.equal(r.status,'promoted');const after=f.commits.get(r.mainCommit).tree.sha;assert.equal(f.getEntry(after,'SYSTEM').sha,f.state.sourceTree);assert.equal(f.getEntry(after,'SYSTEM/backend/old.js'),null);assert.equal(f.getEntry(after,'SYSTEM/apps/backend/start.sh').mode,'100755');assert.equal(f.getEntry(after,'.github/core-x-internal'),null);for(const path of ['LICENSE.md','AGENTS.md','.github/workflows/core-release-to-main.yml','.github/workflows/core-delegated-publish.yml','.github/scripts/promote-core-to-main.mjs',PRODUCT_POLICY_FILE])assert.deepEqual(f.getEntry(after,path),f.getEntry(before,path));assert.deepEqual(f.commits.get(r.mainCommit).parents,[{sha:initialMain},{sha:source0}]);assert.deepEqual(f.state.graphCalls[0].refUpdates,[{name:'refs/heads/main',beforeOid:initialMain,afterOid:r.mainCommit,force:false}]);});
test('repeated exact publication is idempotent and creates no extra objects',async()=>{const f=fixture();await f.promote();const mutations=f.writes.length;const r=await f.promote();assert.equal(r.status,'unchanged');assert.equal(f.writes.length,mutations);assert.equal(f.state.graphCalls.length,1);});
test('unmanaged README before/after managed block survives a later publication',async()=>{const f=fixture({readme:'# Eigene Hinweise\n\nBleibt stehen.\n'});await f.promote();const old=f.readAt(f.state.main,'README.md');changeMainFile(f,'README.md',old+'\nEigener Nachtrag.\n');f.setCandidate('0.1.25','c'.repeat(40),{runId:'53186292809'});const r=await f.promote();const now=f.readAt(r.mainCommit,'README.md');assert.ok(now.startsWith('# Eigene Hinweise\n\nBleibt stehen.\n\n'));assert.ok(now.endsWith('\nEigener Nachtrag.\n'));assert.ok(now.includes('Version:** 0.1.25'));assert.equal(now.split(README_START).length,2);});
test('documentation falls back to actual docs directory when release-specific file absent',async()=>{const f=fixture({releaseDoc:false});const r=await f.promote({readOnly:true});assert.ok(r.readme.includes('[Versionsdokumentation](SYSTEM/docs/)'));});

for(const [title,mutate,code] of [
 ['failed producer',f=>{f.state.run.conclusion='failure'},'MAIN_PUBLICATION_RUN_NOT_SUCCESSFUL'],
 ['unfinished producer',f=>{f.state.run.status='in_progress'},'MAIN_PUBLICATION_RUN_NOT_SUCCESSFUL'],
 ['foreign head repository',f=>{f.state.run.head_repository.full_name='someone/fork'},'MAIN_PUBLICATION_FOREIGN_RUN'],
 ['wrong branch',f=>{f.state.run.head_branch='main'},'MAIN_PUBLICATION_RUN_INVALID'],
 ['wrong workflow path',f=>{f.state.run.path='other.yml'},'MAIN_PUBLICATION_RUN_INVALID'],
 ['wrong workflow trigger',f=>{f.state.run.event='pull_request'},'MAIN_PUBLICATION_RUN_INVALID'],
 ['wrong registered workflow name',f=>{f.state.workflowPatch={name:'unreviewed'}},'MAIN_PUBLICATION_WORKFLOW_INVALID'],
 ['draft release',f=>{f.state.release.draft=true},'MAIN_PUBLICATION_RELEASE_NOT_PUBLISHED'],
 ['prerelease',f=>{f.state.release.prerelease=true},'MAIN_PUBLICATION_RELEASE_NOT_PUBLISHED'],
 ['release target changed',f=>{f.state.release.target_commitish='f'.repeat(40)},'MAIN_PUBLICATION_RELEASE_INVALID'],
 ['release proof wrong attempt',f=>{const p={...f.state.claim,runAttempt:'2'};f.state.release.body='<!-- bonni-core-delegated-publication/v1 -->\n<!-- bonni-core-delegated-proof:'+Buffer.from(JSON.stringify(p)).toString('base64')+' -->'},'MAIN_PUBLICATION_RELEASE_PROOF_MISMATCH'],
 ['release proof wrong inventory syntax',f=>{f.state.release.body=f.state.release.body.replace(/proof:([^ ]+)/u,(_m,b)=>'proof:'+Buffer.from(JSON.stringify({...f.state.claim,sourceInventorySha256:'bad'})).toString('base64'))},'MAIN_PUBLICATION_RELEASE_PROOF_INVALID'],
 ['tag moved',f=>{f.state.tagObject={type:'commit',sha:'e'.repeat(40)}},'MAIN_PUBLICATION_TAG_MISMATCH'],
 ['missing selected installer',f=>{f.state.release.assets.pop()},'MAIN_PUBLICATION_RELEASE_ASSETS_INVALID'],
 ['duplicate source archive',f=>{f.state.release.assets.push(copy(f.state.release.assets[0]))},'MAIN_PUBLICATION_RELEASE_ASSETS_INVALID'],
 ['unuploaded archive',f=>{f.state.release.assets[0].state='new'},'MAIN_PUBLICATION_RELEASE_ASSETS_INVALID'],
 ['bootstrap SYSTEM changed',f=>{changeMainFile(f,'SYSTEM/backend/old.js','unexpected edit')},'MAIN_PUBLICATION_BOOTSTRAP_SYSTEM_CHANGED'],
 ['README marker before first managed record',f=>{changeMainFile(f,'README.md',README_START+'changed'+README_END)},'MAIN_PUBLICATION_UNTRACKED_README_MARKER'],
 ['trusted local policy differs from leased main',f=>{changeMainFile(f,PRODUCT_POLICY_FILE,JSON.stringify({...f.policy,bootstrapSystemTree:'e'.repeat(40)}))},'MAIN_PUBLICATION_POLICY_CHANGED']
])test(title+' is rejected before mutation',()=>rejectsBeforeWrite(mutate,code));

test('annotated tag is peeled to exact source commit',async()=>{const f=fixture();f.state.tagObject={type:'tag',sha:'e'.repeat(40)};f.state.annotatedTag={sha:'e'.repeat(40),object:{type:'commit',sha:source0}};assert.equal((await f.promote({readOnly:true})).status,'ready');});
test('annotation tag loops are rejected without writes',()=>rejectsBeforeWrite(f=>{f.state.tagObject={type:'tag',sha:'e'.repeat(40)};f.state.annotatedTag={sha:'e'.repeat(40),object:{type:'tag',sha:'e'.repeat(40)}}},'MAIN_PUBLICATION_TAG_INVALID'));
test('unselected installer is never accepted as replacement for selected ARM64',async()=>{const f=fixture({platforms:['linux/arm64']});f.state.release.assets=f.state.release.assets.filter(a=>!a.name.includes('ARM64'));await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_RELEASE_ASSETS_INVALID');assert.equal(f.writes.length,0);});
test('manual SYSTEM edits after publication are detected',async()=>{const f=fixture();await f.promote();changeMainFile(f,'SYSTEM/package.json','{"name":"changed"}');const count=f.writes.length;await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_SYSTEM_CHANGED');assert.equal(f.writes.length,count);});
test('modified generated README body is detected and preserved',async()=>{const f=fixture();await f.promote();changeMainFile(f,'README.md',f.readAt(f.state.main,'README.md').replace('## Änderungen','## Ungeprüfte Änderungen'));const count=f.writes.length;await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_README_CHANGED');assert.equal(f.writes.length,count);});
test('removed generated README markers are detected',async()=>{const f=fixture();await f.promote();changeMainFile(f,'README.md',f.readAt(f.state.main,'README.md').replace(README_START,''));const count=f.writes.length;await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_README_MARKERS_CHANGED');assert.equal(f.writes.length,count);});
test('older version is rejected after newer version already mirrored',async()=>{const f=fixture();await f.promote();f.setCandidate('0.1.23','c'.repeat(40),{runId:'53186292809'});const count=f.writes.length;await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_OLDER_VERSION');assert.equal(f.writes.length,count);});
test('same version with another source cannot replace published source',async()=>{const f=fixture();await f.promote();f.setCandidate('0.1.24','c'.repeat(40),{runId:'53186292809'});const count=f.writes.length;await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_SAME_VERSION_CONFLICT');assert.equal(f.writes.length,count);});
test('newer-labelled ancestor or diverged source is rejected',async()=>{for(const status of ['behind','diverged','identical']){const f=fixture();await f.promote();f.setCandidate('0.1.25','c'.repeat(40),{runId:'53186292809'});f.state.comparisonStatus=status;const count=f.writes.length;await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_SOURCE_NOT_FORWARD');assert.equal(f.writes.length,count);}});
test('concurrent main movement after staging never overwrites new main',async()=>{const f=fixture();f.state.afterCommit=async()=>{changeMainFile(f,'AGENTS.md','concurrent administrator note');};await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_HEAD_CHANGED');assert.equal(f.state.graphCalls.length,0);assert.equal(f.readAt(f.state.main,'AGENTS.md'),'concurrent administrator note');});
test('rejected CAS leaves main and published release intact, no force/retry',async()=>{const f=fixture();f.state.rejectGraph=true;const original=copy(f.state.release);await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_REF_UPDATE_UNCONFIRMED');assert.equal(f.state.main,initialMain);assert.equal(f.state.graphCalls.length,1);assert.deepEqual(f.state.release,original);});
test('lost successful ref mutation reply is recovered only by exact own commit readback',async()=>{const f=fixture();f.state.loseGraphReply=true;const r=await f.promote();assert.equal(r.status,'promoted');assert.equal(r.recoveredAfterUnconfirmedMutation,true);assert.equal(f.state.graphCalls.length,1);});
test('changed release after object staging prevents ref update',async()=>{const f=fixture();f.state.afterCommit=async()=>{f.state.release.draft=true};await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_RELEASE_NOT_PUBLISHED');assert.equal(f.state.graphCalls.length,0);assert.equal(f.state.main,initialMain);});
test('staged tree hash mismatch is rejected before creating/updating main commit',async()=>{const f=fixture();f.state.corruptStagedTree=true;await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_STAGED_TREE_MISMATCH');assert.equal(f.state.graphCalls.length,0);assert.equal(f.state.main,initialMain);});
test('JSON escaped duplicate fields and oversized/deep inputs are rejected',()=>{assert.throws(()=>strictJson(Buffer.from('{"version":1,"\\u0076ersion":2}')),e=>e.code==='MAIN_PUBLICATION_JSON_DUPLICATE_KEY');assert.throws(()=>strictJson(Buffer.from('{"x":1}'),2),e=>e.code==='MAIN_PUBLICATION_JSON_LIMIT');assert.throws(()=>strictJson(Buffer.from('['.repeat(25)+'0'+']'.repeat(25))),e=>e.code==='MAIN_PUBLICATION_JSON_DEPTH');});
test('version comparison orders numeric versions and stable/prerelease without downgrading equal build labels',()=>{assert.equal(compareVersions('0.1.100','0.1.24'),1);assert.equal(compareVersions('0.1.24','0.1.24-dev.9'),1);assert.equal(compareVersions('0.1.24-dev.10','0.1.24-dev.9'),1);assert.equal(compareVersions('0.1.24+a','0.1.24+b'),0);assert.equal(compareVersions('90071992547409930.1.0','90071992547409929.1.0'),1);});

test('actual local Git validates identical mapped source tree, executable modes and preserved administrative history',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'bonni-main-map-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const git=args=>execFileSync('git',args,{cwd:dir,encoding:'utf8'}).trim();
 git(['init','--quiet','--object-format=sha1']);git(['config','user.name','Local publication test']);git(['config','user.email','test@example.invalid']);git(['config','commit.gpgsign','false']);
 for(const[path,text]of[['SYSTEM/backend/old.js','old'],['.github/workflows/publish.yml','trustedroot'],['LICENSE.md','license']]){await mkdir(dirname(join(dir,path)),{recursive:true});await writeFile(join(dir,path),text);}
 git(['add','.']);git(['commit','--quiet','--no-verify','-m','main']);const before=git(['rev-parse','HEAD']),beforeTree=git(['rev-parse','HEAD^{tree}']);
 git(['checkout','--quiet','--orphan','source']);git(['rm','-rf','--quiet','.']);
 for(const[path,text]of[['apps/backend/start.sh','#!/bin/sh\ntrue\n'],['packages/sdk/ä.ts','export {};\n'],['docs/RELEASE-0.1.24.md','notes']]){await mkdir(dirname(join(dir,path)),{recursive:true});await writeFile(join(dir,path),text,{mode:path.endsWith('.sh')?0o755:0o644});}
 git(['add','.']);git(['commit','--quiet','--no-verify','-m','source']);const source=git(['rev-parse','HEAD']),sourceTree=git(['rev-parse','HEAD^{tree}']);
 const rows=git(['ls-tree','-z',sourceTree]).split('\0').filter(Boolean).map(line=>{const m=/^(\d+) (\w+) ([a-f0-9]+)\t(.+)$/u.exec(line);return {mode:m[1],type:m[2],sha:m[3],path:m[4]};});assert.equal(gitTreeHash(rows),sourceTree);
 git(['read-tree',beforeTree]);git(['update-index','--force-remove','SYSTEM/backend/old.js']);git(['read-tree','--prefix=SYSTEM/',sourceTree]);const tree=git(['write-tree']);
 assert.equal(git(['rev-parse',tree+':SYSTEM']),sourceTree);assert.equal(git(['rev-parse',tree+':LICENSE.md']),git(['rev-parse',beforeTree+':LICENSE.md']));assert.equal(git(['rev-parse',tree+':.github']),git(['rev-parse',beforeTree+':.github']));assert.match(git(['ls-tree',tree+':SYSTEM/apps/backend']),/^100755 blob [a-f0-9]+\tstart.sh$/u);
 const merged=git(['commit-tree',tree,'-p',before,'-p',source,'-m','published mirror']);assert.deepEqual(git(['rev-list','--parents','-n','1',merged]).split(' '),[merged,before,source]);
});


test('candidate workflow must match the immutable registered main workflow',async()=>{const f=fixture({sourceWorkflow:'unreviewed producer'});await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_WORKFLOW_NOT_REGISTERED');assert.equal(f.writes.length,0);});
test('removed or changed release assets after staging prevent any main update',async()=>{for(const kind of ['removed','digest','size','identity']){const f=fixture();f.state.afterCommit=async()=>{if(kind==='removed')f.state.release.assets.pop();if(kind==='digest')f.state.release.assets[0].digest='sha256:'+'e'.repeat(64);if(kind==='size')f.state.release.assets[0].size++;if(kind==='identity')f.state.release.assets[0].id++;};await assert.rejects(f.promote(),e=>['MAIN_PUBLICATION_RELEASE_ASSETS_CHANGED','MAIN_PUBLICATION_RELEASE_ASSETS_INVALID'].includes(e.code));assert.equal(f.state.graphCalls.length,0);assert.equal(f.state.main,initialMain);}});
test('actual CLI honors workflow dry_run=true and refuses a non-main ref without mutation',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'bonni-main-cli-'));t.after(()=>rm(dir,{recursive:true,force:true}));const f=fixture();await f.promote({readOnly:true});
 const documents={};for(const call of [...f.calls])if(call.method==='GET')documents[call.endpoint]=await f.api(call.endpoint);
 await mkdir(join(dir,'.github/scripts'),{recursive:true});await writeFile(join(dir,'.github/scripts/promote-core-to-main.mjs'),await readFile(fileURLToPath(new URL('./promote-core-to-main.mjs',import.meta.url))));await writeFile(join(dir,PRODUCT_POLICY_FILE),JSON.stringify(f.policy));
 const event={repository:{full_name:REPOSITORY},inputs:{publication_run_id:publicationId}},eventPath=join(dir,'event.json'),preload=join(dir,'stub.mjs');await writeFile(eventPath,JSON.stringify(event));
 await writeFile(preload,'const documents='+JSON.stringify(documents)+';globalThis.fetch=async(url,o)=>{if(o.method!=="GET")throw new Error("MUTATION_ATTEMPT");const key=url.replace("https://api.github.com/repos/'+REPOSITORY+'","");if(!Object.hasOwn(documents,key))throw new Error("UNKNOWN_READ");return new Response(JSON.stringify(documents[key]),{status:200});};');
 const env={...process.env,GITHUB_REPOSITORY:REPOSITORY,GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_EVENT_PATH:eventPath,MAIN_PUBLICATION_RUN_ID:publicationId,MAIN_PUBLICATION_DRY_RUN:'true',GH_TOKEN:'synthetic-token-never-output',GITHUB_OUTPUT:join(dir,'output.txt'),GITHUB_STEP_SUMMARY:join(dir,'summary.md')};delete env.MAIN_PUBLICATION_READ_ONLY;
 const args=['--import',preload,join(dir,'.github/scripts/promote-core-to-main.mjs')],run=spawnSync(process.execPath,args,{env,encoding:'utf8'});assert.equal(run.status,0,run.stderr);const result=JSON.parse(run.stdout);assert.equal(result.status,'ready');assert.equal(result.readOnly,true);assert.match(await readFile(env.GITHUB_OUTPUT,'utf8'),/status=ready/);assert.match(await readFile(env.GITHUB_STEP_SUMMARY,'utf8'),/main:SYSTEM/);assert.ok(!(run.stdout+run.stderr).includes(env.GH_TOKEN));
 const wrongRef=spawnSync(process.execPath,args,{env:{...env,GITHUB_REF:'refs/heads/x'},encoding:'utf8'});assert.equal(wrongRef.status,1);assert.equal(JSON.parse(wrongRef.stderr).code,'MAIN_PUBLICATION_REF_INVALID');
});


test('supported build-metadata releases advance only with later publication and strict source progress',async()=>{
 const f=fixture();await f.promote();
 f.setCandidate('0.1.24+f','c'.repeat(40),{runId:'53186292809'});f.state.release.published_at='2027-01-01T19:40:00Z';
 const first=await f.promote();assert.equal(first.status,'promoted');assert.equal(first.version,'0.1.24+f');
 f.setCandidate('0.1.24+g','d'.repeat(40),{runId:'53186292810'});f.state.release.published_at='2027-01-01T19:41:00Z';
 const next=await f.promote();assert.equal(next.status,'promoted');assert.equal(next.version,'0.1.24+g');assert.equal((await f.promote()).status,'unchanged');
});
test('build-metadata release with older or equal publication date is rejected before mutation',async()=>{
 for(const publishedAt of ['2027-01-01T19:39:04Z','2027-01-01T19:39:05Z']){const f=fixture();await f.promote();f.setCandidate('0.1.24+f','c'.repeat(40),{runId:'53186292809'});f.state.release.published_at=publishedAt;const count=f.writes.length;await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_BUILD_METADATA_ORDER');assert.equal(f.writes.length,count);}
});
test('build-metadata release without strict source progress is rejected before mutation',async()=>{
 for(const status of ['behind','identical','diverged']){const f=fixture();await f.promote();f.setCandidate('0.1.24+f','c'.repeat(40),{runId:'53186292809'});f.state.release.published_at='2027-01-01T19:40:00Z';f.state.comparisonStatus=status;const count=f.writes.length;await assert.rejects(f.promote(),e=>e.code==='MAIN_PUBLICATION_SOURCE_NOT_FORWARD');assert.equal(f.writes.length,count);}
});
