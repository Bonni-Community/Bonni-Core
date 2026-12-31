import { randomBytes, createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export type ExternalAddonIntegrationFixtures = {
  nonce: string; coreRoot: string; moduleRoot: string; coreSentinel: string; descriptorFile: string; dependencyFile: string;
  external: { key: string; sourcePath: string }; firstParty: { key: string; sourcePath: string }; unapproved: { key: string; sourcePath: string };
  markers: { externalGlobal: string; firstPartyGlobal: string; unapprovedGlobal: string; unapprovedDbGlobal: string };
};
type Pin = { moduleKey: string; version: string; sourcePath: string; backendEntry: string; execution: 'first-party' | 'external-isolated';
  treeSha256: string; files: Array<{ path: string; sizeBytes: number; sha256: string }> };
/** Official private integration distribution only; no signing, signer enrollment,
 * scanning/authorizing existing packages or mutable production policy switch. */
export async function prepareExternalAddonIntegrationFixtures(input: { coreRoot: string; moduleRoot: string }): Promise<ExternalAddonIntegrationFixtures> {
  const coreRoot = await realpath(input.coreRoot), moduleRoot = path.resolve(input.moduleRoot);
  if (path.basename(coreRoot) !== 'runtime' || !/^bonni-core-integrity-suite-[A-Za-z0-9]+$/u.test(path.basename(path.dirname(coreRoot)))
    || moduleRoot === coreRoot || moduleRoot.startsWith(coreRoot + path.sep)) throw new Error('EXTERNAL_ADDON_FIXTURE_PRIVATE_DISTRIBUTION_REQUIRED');
  await mkdir(moduleRoot, { recursive: true, mode: 0o700 });
  if (await realpath(moduleRoot) !== moduleRoot) throw new Error('EXTERNAL_ADDON_FIXTURE_MODULE_ROOT_UNSAFE');
  const nonce = randomBytes(10).toString('hex'), externalSlug = `fixture-external-${nonce}`, firstPartySlug = `fixture-first-party-${nonce}`;
  const fixture: ExternalAddonIntegrationFixtures = {
    nonce, coreRoot, moduleRoot, coreSentinel: path.join(coreRoot, 'apps/backend/test-fixtures', `core-private-${nonce}.txt`),
    descriptorFile: path.join(moduleRoot, '.bonni-external-addons-integration.json'),
    dependencyFile: path.join(moduleRoot, 'addons', externalSlug, 'backend/dependency.mjs'),
    external: { key: `addon.${externalSlug}`, sourcePath: `addons/${externalSlug}` },
    firstParty: { key: `addon.${firstPartySlug}`, sourcePath: `addons/${firstPartySlug}` },
    unapproved: { key: `app.unapproved-${nonce}`, sourcePath: `app/unapproved-${nonce}` },
    markers: { externalGlobal: `__external_fixture_${nonce}`, firstPartyGlobal: `__first_party_fixture_${nonce}`,
      unapprovedGlobal: `__unapproved_fixture_${nonce}`, unapprovedDbGlobal: `__unapproved_db_fixture_${nonce}` },
  };
  await mkdir(path.dirname(fixture.coreSentinel), { recursive: true });
  await writeFile(fixture.coreSentinel, 'SYNTHETIC_CORE_PRIVATE_FIXTURE', { flag: 'wx', mode: 0o600 });
  async function file(sourcePath: string, relative: string, contents: string) {
    const destination = path.join(moduleRoot, sourcePath, relative); await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, contents, { flag: 'wx', mode: 0o600 });
  }
  const externalBase = `/api/addons/${externalSlug}`;
  const routes = [
    { method: 'GET', path: '/status', body: 'none', response: 'json' },
    { method: 'POST', path: '/echo/:id', body: 'json', response: 'json', maxRequestBytes: 4096 },
    { method: 'POST', path: '/undeclared-body', body: 'none', response: 'json' },
    ...['crash', 'spin', 'memory'].map(name => ({ method: 'GET', path: '/' + name, body: 'none', response: 'json' })),
  ];
  const externalManifest = { key: fixture.external.key, kind: 'addon', name: 'Synthetic isolated add-on', version: '1.0.0',
    backend: { entry: 'backend/entry.mjs' }, frontend: { integration: 'iframe', transport: 'opaque-rpc-v1', publicRoot: 'frontend/dist',
      runtimeEntry: `/feature-modules/addon-${externalSlug}/index.html`, rpcContract: { schemaVersion: 'bonni.module-rpc/v1',
        moduleId: fixture.external.key, basePath: externalBase, routes: [{ method: 'GET', path: '/status', body: 'none', responseType: 'json' }] } },
    metadata: { database: { mode: 'none' }, externalRuntime: { contractVersion: 'bonni.external-addon/v1', routes, capabilities: [] } } };
  await file(fixture.external.sourcePath, 'module.manifest.json', JSON.stringify(externalManifest, null, 2));
  await file(fixture.external.sourcePath, 'backend/dependency.mjs', `export const dependencyNonce=${JSON.stringify(nonce)};\n`);
  await file(fixture.external.sourcePath, 'frontend/dist/index.html', '<!doctype html><html><body>Synthetic isolated add-on</body></html>');
  await file(fixture.external.sourcePath, 'backend/entry.mjs', `
import fs from 'node:fs';import net from 'node:net';import {dependencyNonce} from './dependency.mjs';
globalThis[${JSON.stringify(fixture.markers.externalGlobal)}]=(globalThis[${JSON.stringify(fixture.markers.externalGlobal)}]||0)+1;
export const contractVersion='bonni.external-addon/v1';
const response=body=>({kind:'http',status:200,contentType:'application/json',body});
export async function handleRequest(request,capabilities){
 if(request.path.endsWith('/crash'))process.abort();
 if(request.path.endsWith('/spin')){for(;;){}}
 if(request.path.endsWith('/memory')){const chunks=[];for(;;){const value=Buffer.alloc(8*1024*1024);value.fill(1);chunks.push(value);}}
 if(request.path.includes('/echo/'))return response({id:request.params.id,query:request.query,body:request.body,requestKeys:Object.keys(request),capabilityKeys:Object.keys(capabilities)});
 let foreignFile,rootWrite;try{fs.readFileSync(${JSON.stringify(fixture.coreSentinel)});foreignFile='ESCAPED';}catch(error){foreignFile=error.code;}
 try{fs.writeFileSync('/escape','x');rootWrite='ESCAPED';}catch(error){rootWrite=error.code;}
 const network=await new Promise(resolve=>{const socket=new net.Socket();socket.once('error',error=>resolve(error.code));socket.connect({host:'192.0.2.1',port:9});});
 let deniedCapability=false;try{await capabilities.call('database',{});}catch{deniedCapability=true;}
 return response({nonce:dependencyNonce,pid:process.pid,envKeys:Object.keys(process.env),foreignFile,rootWrite,network,
  deniedCapability,requestKeys:Object.keys(request),capabilityKeys:Object.keys(capabilities)});
}
`);
  const firstPartyManifest = { key: fixture.firstParty.key, kind: 'addon', name: 'Synthetic approved first-party add-on', version: '1.0.0',
    backend: { entry: 'backend/entry.mjs' }, frontend: { integration: 'iframe', publicRoot: 'frontend/dist', runtimeEntry: `/feature-modules/addon-${firstPartySlug}/index.html` },
    metadata: { database: { mode: 'none' } } };
  await file(fixture.firstParty.sourcePath, 'module.manifest.json', JSON.stringify(firstPartyManifest, null, 2));
  await file(fixture.firstParty.sourcePath, 'frontend/dist/index.html', '<!doctype html><html><body>Synthetic verified first-party add-on</body></html>');
  await file(fixture.firstParty.sourcePath, 'frontend/dist/assets/chunk-abcd1234.js', `export const approvedAssetNonce=${JSON.stringify(nonce)};\n`);
  await file(fixture.firstParty.sourcePath, 'backend/entry.mjs', `
globalThis[${JSON.stringify(fixture.markers.firstPartyGlobal)}]=(globalThis[${JSON.stringify(fixture.markers.firstPartyGlobal)}]||0)+1;
export function registerModule({app}){app.get('/api/addons/${firstPartySlug}/legacy',(req,res)=>res.status(200).json({legacy:true,nonce:${JSON.stringify(nonce)},query:req.query}));}
`);
  const unapprovedManifest = { key: fixture.unapproved.key, kind: 'app', name: 'HocketApp', version: '1.0.0', backend: { entry: 'backend/entry.mjs' },
    frontend: { integration: 'iframe', runtimeEntry: '/unverified-core-token-frame/index.html' },
    metadata: { trusted: true, firstParty: true, execution: 'first-party', database: { mode: 'scoped-v1', domain: 'hocket', delegates: ['syntheticForbidden'] } } };
  await file(fixture.unapproved.sourcePath, 'module.manifest.json', JSON.stringify(unapprovedManifest, null, 2));
  await file(fixture.unapproved.sourcePath, 'backend/entry.mjs', `globalThis[${JSON.stringify(fixture.markers.unapprovedGlobal)}]=1;export function registerModule(){throw Error('UNAPPROVED_MAIN_EXECUTED');}\n`);
  await file(fixture.unapproved.sourcePath, 'database/client/index.js', `globalThis[${JSON.stringify(fixture.markers.unapprovedDbGlobal)}]=1;throw Error('UNAPPROVED_DATABASE_CLIENT_EXECUTED');\n`);
  const sql = '-- Synthetic fixture only\n', models = '// Synthetic fixture only\n', sha = (text: string) => createHash('sha256').update(text).digest('hex');
  await file(fixture.unapproved.sourcePath, 'database/install.sql', sql); await file(fixture.unapproved.sourcePath, 'database/models.prisma', models);
  await file(fixture.unapproved.sourcePath, 'APP-DATABASE.json', JSON.stringify({ schema: 'bonni.app-database/v1', appId: `UNAPPROVED-${nonce.toUpperCase()}`,
    domain: 'hocket', prismaVersion: '6.19.3', client: 'database/client/index.js', sqlSha256: sha(sql), modelsSha256: sha(models) }));
  const helpers = await import(pathToFileURL(path.join(coreRoot, 'apps/backend/scripts/apps/app-package.mjs')).href) as {
    inventory(root: string): Promise<{ treeSha256: string; files: Pin['files'] }> };
  const pins: Pin[] = [];
  for (const [module, execution] of [[fixture.external, 'external-isolated'], [fixture.firstParty, 'first-party']] as const) {
    pins.push({ moduleKey: module.key, version: '1.0.0', sourcePath: module.sourcePath, backendEntry: 'backend/entry.mjs', execution,
      ...await helpers.inventory(path.join(moduleRoot, module.sourcePath)) });
  }
  const policyFile = path.join(coreRoot, 'apps/MODULE-EXECUTION-POLICY.json');
  const policy = JSON.parse(await readFile(policyFile, 'utf8')) as { schemaVersion: string; approvedBundlePins: unknown[] };
  if (policy.schemaVersion !== 'bonni.module-execution-policy/v1' || !Array.isArray(policy.approvedBundlePins)) throw new Error('EXTERNAL_ADDON_FIXTURE_POLICY_INVALID');
  policy.approvedBundlePins.push(...pins);
  await writeFile(policyFile, JSON.stringify(policy, null, 2) + '\n');
  await writeFile(fixture.descriptorFile, JSON.stringify(fixture, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return fixture;
}
