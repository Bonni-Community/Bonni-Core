import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

// Exercise real discovery, Core services, router publication and disposal with
// a pair of disposable, independently versioned packages. No external DB.
test('Gourmet stays loaded while Stüberl is replaced, and vice versa', async t=>{
  const root=await mkdtemp(path.join(tmpdir(), 'bonni-independent-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  Object.assign(process.env,{
    MASTER_KEY:randomUUID(), DATABASE_URL:'postgresql://test:test@127.0.0.1:1/test',
    BONNI_RUNTIME_STATE_ROOT:path.join(root,'state'), BONNI_LOG_ROOT:path.join(root,'logs'),
    BONNI_MODULE_PACKAGE_ROOT:root, BONNI_PRODUCT_ROOT:root,
  });
  const {refreshRuntimeModule:load,deactivateRuntimeModule:stop}=await import('../dist/platform/module-manager/loader/module-runtime.service.js');
  const {coreEventBus:bus}=await import('../dist/core/event-bus/event-bus.js');
  const app='app.stueberlapp',addon='addon.gourmet';
  async function put(key,n,options={}) {
    const kind=key.split('.')[0],name=key.split('.')[1];
    const dir=path.join(root,kind==='addon'?'add-on':'app',name);
    const backend={entry:'backend/dist/registerFeatureModule.js'};
    const version='0.1.1-x-DEV'+n+'+a';
    await mkdir(path.join(dir,'backend/dist'),{recursive:true});
    await writeFile(path.join(dir,'module.manifest.json'),JSON.stringify({
      key,kind,name,backend,version,metadata:{coreLine:'x',database:{mode:'none'}}
    }));
    await writeFile(path.join(dir,'package.json'),JSON.stringify({name,type:'module'}));
    await writeFile(path.join(dir,backend.entry),`
      import {Router} from '@bonni/core-http';
      import {randomUUID} from 'node:crypto';
      ${options.local ? "import './dep.js';" : ''}
      export function registerModule({app,services}) {
        const id=randomUUID();
        app.use('/api/${kind}s/${name}',Router());
        const off=services.eventBus.on('test:version', log => log.push({key:'${key}',n:${n},id}));
        return async function dispose(){
          await new Promise(resolve=>setTimeout(resolve,5));
          off();
          ${options.fail ? "throw new Error('test cleanup failure');":''}
        };
      }`);
    return {key,kind,name,version,enabled:true,installed:true,sourcePath:path.relative(root,dir),backendEntry:backend.entry};
  }
  async function active(){
    const log=[];
    await bus.emit('test:version',log);
    return log.sort((a,b)=>a.key.localeCompare(b.key));
  }
  async function mustLoad(module) {
    const result=await load(module);
    assert.equal(result.status,'loaded',result.error);
  }
  await mustLoad(await put(app,39));
  await mustLoad(await put(addon,37));
  const [g,s]=await active();
  assert.deepEqual([g.n,s.n],[37,39]);
  const stopping=stop(app);
  const updated=await put(app,41);
  await Promise.all([stopping,mustLoad(updated)]);
  const [sameG,newS]=await active();
  assert.deepEqual(sameG,g);
  assert.equal(newS.n,41);
  assert.deepEqual(await active(),[g,newS]);
  await stop(addon);
  assert.deepEqual(await active(),[newS]);
  await mustLoad(await put(addon,38,{fail:true}));
  const [newG,sameS]=await active();
  assert.deepEqual(sameS,newS);
  assert.equal(newG.n,38);
  await assert.rejects(stop(addon),/test cleanup failure/);
  const replacement=await put(addon,39);
  assert.equal((await load(replacement)).error,'MODULE_RUNTIME_RESTART_REQUIRED');
  assert.equal((await load(replacement)).error,'MODULE_RUNTIME_RESTART_REQUIRED');
  await stop(app);
  assert.match((await load(await put(app,42,{local:true}))).error,/MODULE_RUNTIME_SINGLE_FILE_REQUIRED/);
  assert.deepEqual(await active(),[]);
  await mustLoad(await put(app,41));
  assert.equal((await active())[0].n,41);
  await stop(app);
  // A normal package still needs a clean process for a dependency-graph change.
  const regular='app.other';
  const ordinary=await put(regular,1);
  await writeFile(path.join(root,ordinary.sourcePath,ordinary.backendEntry),'export const registerModule=()=>()=>{};');
  await mustLoad(ordinary);
  await stop(regular);
  assert.equal((await load({...ordinary,version:'0.1.1-x-DEV2+a'})).error,'MODULE_RUNTIME_RESTART_REQUIRED');
});
