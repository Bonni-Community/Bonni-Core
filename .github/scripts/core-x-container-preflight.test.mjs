import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, symlink, link, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { SOURCE_TRUST, BUILT_TRUST, validatePreflightContext, assertRuntimePayloadIsolation,
  publicFile, syntheticDockerfile, writeSyntheticContext, validateSyntheticContext,
  assertOwnedExport, assertOwnedSyntheticImage, publicFailure, SMOKE_PHASES, extractSmokePhase, command } from './core-x-container-preflight.mjs';

const sha = 'a'.repeat(40), hash = 'b'.repeat(64), nonce = 'c'.repeat(32), id = 'sha256:' + hash;
const unsigned = 'bonni-core-unsigned:0.1.24-' + sha;
const env = () => ({ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'Bonni-Community/Bonni-Core',
  GITHUB_REF: 'refs/heads/x', GITHUB_SHA: sha, GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1',
  DATABASE_IMAGE: 'postgres@sha256:' + hash, PROXY_IMAGE: 'nginx@sha256:' + hash });
const file = path => ({ path, type: 'file', size: 23, sha256: hash, executable: false });
const payload = () => ({ schema: 'bonni.core-integrity/v1', product: 'bonni-core', line: 'x',
  version: '0.1.24', platform: 'linux', arch: 'x64', nodeMajor: 24,
  files: [BUILT_TRUST, SOURCE_TRUST, 'package.json'].sort().map(file) });
function synthetic() {
  const value = payload();
  for (const entry of value.files) if ([BUILT_TRUST, SOURCE_TRUST].includes(entry.path)) {
    entry.size = 55; entry.sha256 = 'd'.repeat(64);
  }
  return value;
}
const hashBytes = bytes => createHash('sha256').update(bytes).digest('hex');
async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'bonni-preflight-test-'));
  t.after(() => rm(root, { recursive: true, force: true })); return root;
}

test('preflight binds the real prepare commit, linux/amd64, Node 24 and immutable service images', () => {
  assert.deepEqual(validatePreflightContext(env(), 'linux', 'x64', 24), { unsigned, database: env().DATABASE_IMAGE, proxy: env().PROXY_IMAGE });
  for (const change of [{ GITHUB_ACTIONS: 'false' }, { GITHUB_REPOSITORY: 'other/repo' },
    { GITHUB_REF: 'refs/heads/main' }, { GITHUB_SHA: 'not-a-commit' }, { GITHUB_RUN_ID: '../1' },
    { GITHUB_RUN_ATTEMPT: '0' }, { DATABASE_IMAGE: 'postgres:latest' }, { PROXY_IMAGE: 'evil@sha256:' + hash }]) {
    assert.throws(() => validatePreflightContext({ ...env(), ...change }, 'linux', 'x64', 24));
  }
  for (const variant of [['win32', 'x64', 24], ['linux', 'arm64', 24], ['linux', 'x64', 22]]) {
    assert.throws(() => validatePreflightContext(env(), ...variant));
  }
});

test('synthetic inventory permits exactly the two public trust entries and preserves all other records', () => {
  assert.equal(assertRuntimePayloadIsolation(payload(), synthetic()), 3);
  const original = payload(), changed = synthetic();
  original.files.push({ path: 'vendor/link', type: 'symlink', target: 'inside' });
  changed.files.push({ path: 'vendor/link', type: 'symlink', target: 'inside' });
  assert.equal(assertRuntimePayloadIsolation(original, changed), 4);
  changed.files.at(-1).target = 'elsewhere';
  assert.throws(() => assertRuntimePayloadIsolation(original, changed));
});

test('synthetic inventory rejects drift, extra/missing/reordered files, permissions and schema changes', () => {
  for (const mutate of [value => { value.version = '0.1.25'; }, value => { value.arch = 'arm64'; },
    value => { value.extra = true; }, value => { value.files.at(-1).sha256 = 'e'.repeat(64); },
    value => { value.files.push(file('extra')); }, value => { value.files.pop(); },
    value => { value.files.reverse(); }, value => { value.files[0].executable = true; },
    value => { value.files[0].type = 'symlink'; }, value => { value.files[0].size = -1; },
    value => { value.files[0].sha256 = 'bad'; }, value => { value.files[0].mode = 0o777; }]) {
    const changed = synthetic(); mutate(changed); assert.throws(() => assertRuntimePayloadIsolation(payload(), changed));
  }
  assert.throws(() => assertRuntimePayloadIsolation(payload(), payload()));
  const duplicate = synthetic(); duplicate.files[1].path = duplicate.files[0].path;
  assert.throws(() => assertRuntimePayloadIsolation(payload(), duplicate));
});

test('Dockerfile allows only an exact local unsigned prepare tag and three public overlays', () => {
  const text = syntheticDockerfile(unsigned);
  assert.equal(text.split('\n').filter(Boolean).length, 4);
  assert.ok(text.startsWith('FROM ' + unsigned + '\n'));
  assert.equal((text.match(/COPY /gu) ?? []).length, 3);
  assert.ok(!text.includes('RUN ') && !text.includes('ARG ') && !text.includes('ADD '));
  for (const value of ['latest', unsigned + '\nRUN evil', 'https://other', 'sha256:' + hash,
    'bonni-core-unsigned:0.1.23-' + sha]) assert.throws(() => syntheticDockerfile(value));
});

test('context contains only Dockerfile, two public trust files and the public manifest', async t => {
  const root = await temporary(t), runtime = join(root, 'runtime'), context = join(root, 'context');
  for (const source of [SOURCE_TRUST, BUILT_TRUST]) {
    await mkdir(join(runtime, source, '..'), { recursive: true });
    await writeFile(join(runtime, source), 'export const publicTrust = "public";\n');
  }
  await writeFile(join(runtime, 'CORE-INTEGRITY.json'), JSON.stringify({ keyId: 'synthetic-suite-example', signature: 'public' }));
  await writeFile(join(root, 'private.pem'), '-----BEGIN ' + 'PRIVATE KEY-----\nnever-copy');
  const expected = await writeSyntheticContext(runtime, context, unsigned);
  assert.deepEqual(Object.keys(expected).sort(), ['CORE-INTEGRITY.json', 'Dockerfile', 'trust-built.js', 'trust-source.ts']);
  await validateSyntheticContext(context, expected);
  assert.equal(hashBytes(await readFile(join(context, 'Dockerfile'))), expected.Dockerfile);
  await writeFile(join(context, 'extra.txt'), 'unexpected');
  await assert.rejects(() => validateSyntheticContext(context, expected));
});

test('public file reader rejects private PEM, symlinks, hardlinks, empty and oversized files', async t => {
  const root = await temporary(t), good = join(root, 'good'); await writeFile(good, 'public bytes');
  assert.equal((await publicFile(good)).toString(), 'public bytes');
  await assert.rejects(() => publicFile(good, 3));
  const symbolic = join(root, 'symlink'); await symlink(good, symbolic);
  await assert.rejects(() => publicFile(symbolic));
  const hard = join(root, 'hard'); await link(good, hard);
  await assert.rejects(() => publicFile(hard));
  await writeFile(join(root, 'empty'), ''); await assert.rejects(() => publicFile(join(root, 'empty')));
  await writeFile(join(root, 'key'), '-----BEGIN ED25519 ' + 'PRIVATE KEY-----\nsecret');
  await assert.rejects(() => publicFile(join(root, 'key')), { code: 'PRIVATE_INPUT_REJECTED' });
});

test('context revalidation rejects changed bytes, links, directories and incomplete expected inventory', async t => {
  const root = await temporary(t), expected = {};
  for (const name of ['CORE-INTEGRITY.json', 'Dockerfile', 'trust-built.js', 'trust-source.ts']) {
    await writeFile(join(root, name), 'public'); expected[name] = hashBytes('public');
  }
  await validateSyntheticContext(root, expected);
  await writeFile(join(root, 'trust-source.ts'), 'drift');
  await assert.rejects(() => validateSyntheticContext(root, expected));
  await writeFile(join(root, 'trust-source.ts'), 'public');
  await assert.rejects(() => validateSyntheticContext(root, { ...expected, extra: hash }));
  await rm(join(root, 'trust-built.js')); await mkdir(join(root, 'trust-built.js'));
  await assert.rejects(() => validateSyntheticContext(root, expected));
});

test('owned export cleanup accepts only the unique name, exact unsigned image and session label', () => {
  const name = 'bonni-synthetic-export-' + nonce;
  const value = { Id: 'e'.repeat(64), Name: '/' + name, Image: id, Config: { Labels: { 'org.bonni.synthetic-preflight': nonce } } };
  assert.equal(assertOwnedExport(value, id, name, nonce), value.Id);
  for (const change of [{ Id: 'invalid' }, { Name: '/foreign' }, { Image: 'sha256:' + 'f'.repeat(64) },
    { Config: { Labels: {} } }]) assert.throws(() => assertOwnedExport({ ...value, ...change }, id, name, nonce));
});

test('synthetic image cleanup rejects foreign tag, label, architecture and image identity', () => {
  const tag = 'bonni-core-synthetic-ci-test:' + nonce;
  const value = { Id: id, Os: 'linux', Architecture: 'amd64', RepoTags: [tag], Config: { Labels: { 'org.bonni.synthetic-preflight': nonce } } };
  assert.equal(assertOwnedSyntheticImage(value, tag, nonce), id);
  for (const change of [{ Id: 'invalid' }, { Os: 'windows' }, { Architecture: 'arm64' },
    { RepoTags: ['bonni-core:0.1.24-amd64'] }, { Config: { Labels: {} } }]) {
    assert.throws(() => assertOwnedSyntheticImage({ ...value, ...change }, tag, nonce));
  }
  assert.throws(() => assertOwnedSyntheticImage(value, 'bonni-core:0.1.24-amd64', nonce));
});

test('public failures never include assertion messages, stdout/stderr, paths or arbitrary error fields', () => {
  const secret = '-----BEGIN ' + 'PRIVATE KEY-----synthetic-secret';
  const error = Object.assign(new Error(secret), { name: 'AssertionError', stdout: secret, stderr: secret,
    code: secret, expected: secret, actual: secret, status: 1, path: secret });
  const result = publicFailure('fixture', error);
  assert.deepEqual(result, { schema: 'bonni.core-container-preflight/v1', passed: false, phase: 'fixture',
    error: 'PREFLIGHT_FAILED', name: 'AssertionError', status: 1 });
  assert.ok(!JSON.stringify(result).includes(secret));
  assert.equal(publicFailure(secret, error).phase, 'context');
  for (const code of ['PRIVATE_INPUT_REJECTED', 'COMMAND_FAILED', 'LOCAL_DAEMON_REQUIRED', 'CLEANUP_UNCONFIRMED']) {
    assert.equal(publicFailure('cleanup', { code }).error, code);
  }
});

test('workflow preflight runs only during prepare, before runtime export and signing handoff', async () => {
  const workflow = await readFile(new URL('../workflows/core-x-container.yml', import.meta.url), 'utf8');
  const prepare = workflow.slice(workflow.indexOf('\n  prepare:'), workflow.indexOf('\n  finish:'));
  assert.ok(prepare.includes("if: needs.plan.outputs.phase == 'prepare'"));
  assert.ok(prepare.indexOf('setup-addon-isolation-host.sh') < prepare.indexOf('core-x-container-preflight.mjs'));
  assert.ok(prepare.indexOf('core-x-container-preflight.mjs') < prepare.indexOf('docker cp'));
  assert.ok(prepare.includes('DATABASE_IMAGE: ${{ steps.bases.outputs.database_image }}'));
  assert.ok(prepare.includes('PROXY_IMAGE: ${{ steps.bases.outputs.proxy_image }}'));
  assert.equal(workflow.split('node .github/scripts/core-x-container-preflight.mjs').length - 1, 1);
  const source = await readFile(new URL('./core-x-container-preflight.mjs', import.meta.url), 'utf8');
  for (const prohibited of ['docker push', 'exportVerification()', 'GITHUB_TOKEN', 'GH_TOKEN', 'docker login']) {
    assert.ok(!source.includes(prohibited));
  }
});


test('smoke diagnostics select only complete allowlisted phase lines and discard arbitrary output', () => {
  const secret='-----BEGIN '+'PRIVATE KEY-----synthetic-diagnostic-material';
  for(const phase of SMOKE_PHASES){
    assert.equal(extractSmokePhase(secret+'\nBONNI_CORE_SMOKE_PHASE:'+phase+'\n'+secret),phase);
    assert.equal(extractSmokePhase(Buffer.from('BONNI_CORE_SMOKE_PHASE:'+phase+'\r\n')),phase);
  }
  assert.equal(extractSmokePhase('BONNI_CORE_SMOKE_PHASE:integrity\nBONNI_CORE_SMOKE_PHASE:bootstrap\n'), 'bootstrap');
  for(const invalid of [secret,'BONNI_CORE_SMOKE_PHASE:'+secret,'prefix BONNI_CORE_SMOKE_PHASE:bootstrap',
    'BONNI_CORE_SMOKE_PHASE:bootstrap '+secret,'BONNI_CORE_SMOKE_PHASE:unknown','BONNI_CORE_SMOKE_PHASE:bootstrap\0',
    'BONNI_CORE_SMOKE_PHASE:BOOTSTRAP',{toString:()=>secret},undefined]){
    assert.equal(extractSmokePhase(invalid),undefined);
  }
  assert.equal(extractSmokePhase('BONNI_CORE_SMOKE_PHASE:probe\nBONNI_CORE_SMOKE_PHASE:'+secret),'probe');
});
test('public failure permits a fixed smoke subphase only in the smoke phase', () => {
  const secret='diagnostic-private-value';
  for(const phase of SMOKE_PHASES){
    assert.equal(publicFailure('smoke',{smokePhase:phase,stdout:secret,stderr:secret,message:secret}).smokePhase,phase);
    for(const outer of ['context','source','fixture','build','integrity','host-policy','unchanged','cleanup']){
      assert.equal(Object.hasOwn(publicFailure(outer,{smokePhase:phase}), 'smokePhase'),false);
    }
  }
  for(const invalid of [secret,'bootstrap '+secret,{},['bootstrap'],undefined]){
    const result=publicFailure('smoke',{smokePhase:invalid,stdout:secret,stderr:secret,message:secret});
    assert.equal(Object.hasOwn(result,'smokePhase'),false);assert.equal(JSON.stringify(result).includes(secret),false);
  }
});
test('actual command failure exposes only the opted-in allowlisted smoke phase', () => {
  const secret='-----BEGIN '+'PRIVATE KEY-----synthetic-child-material';
  const args=['--eval','process.stderr.write('+JSON.stringify(secret+'\nBONNI_CORE_SMOKE_PHASE:bootstrap\n'+secret)+');process.stdout.write('+JSON.stringify(secret)+');process.exit(7)'];
  for(const enabled of [false,true]){
    assert.throws(()=>command(process.execPath,args,{},5000,enabled),error=>{
      const result=publicFailure('smoke',error);
      assert.deepEqual(result,{schema:'bonni.core-container-preflight/v1',passed:false,phase:'smoke',error:'COMMAND_FAILED',
        name:'Error',status:7,...(enabled?{smokePhase:'bootstrap'}:{})});
      assert.equal(JSON.stringify(result).includes(secret),false);
      assert.equal(Object.hasOwn(error,'stdout'),false);assert.equal(Object.hasOwn(error,'stderr'),false);
      assert.equal(Object.hasOwn(error,'cause'),false);assert.equal(error.message,'COMMAND_FAILED');return true;
    });
  }
});
test('production smoke phase markers match the fixed preflight allowlist', async () => {
  const source=await readFile(new URL('../../deploy/core-x/smoke.sh',import.meta.url),'utf8');
  const calls=[...source.matchAll(/^\s*smoke_phase ([a-z-]+)$/gmu)].map(match=>match[1]);
  assert.deepEqual([...new Set(calls)].sort(),[...SMOKE_PHASES].sort());
  assert.ok(source.includes('printf \'BONNI_CORE_SMOKE_PHASE:%s\\n\' "$1" >&2'));
  const preflight=await readFile(new URL('./core-x-container-preflight.mjs',import.meta.url),'utf8');
  assert.ok(preflight.includes("join(ROOT, 'deploy/core-x/smoke.sh'), syntheticId, references.database, references.proxy, originalId], env, 30 * 60000, true)"));
});
