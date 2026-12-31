import test from 'node:test';
import {strict as assert} from 'node:assert';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from '@bonni/core-http';
import {randomBytes} from 'node:crypto';
process.env.DATABASE_URL='postgresql://test:test@127.0.0.1:1/gourmet_fixture';
process.env.MASTER_KEY=randomBytes(32).toString('hex');
const {registerLateGourmetFrontend}=await import('../dist/platform/module-manager/frontend/module-frontend-runtime.js');
test('the first standalone install after boot can open the nested extension and then deactivate it',async t=>{
  const root=await mkdtemp(join(tmpdir(),'late-gourmet-'));
  const app=http(), folder='addons/gourmet', mount='/feature-modules/gourmet';
  let row=null;
  registerLateGourmetFrontend(app,root,async key=>{assert.equal(key,'addon.gourmet');return row;});
  const nest=await app.createNestApplication();
  t.after(async()=>{await nest.close();await rm(root,{recursive:true,force:true})});
  const server=nest.getHttpAdapter().getInstance();
  const load=(path='index.html')=>server.inject({method:'GET',url:mount+'/'+path});
  assert.equal((await load()).statusCode,404);
  const dir=join(root,folder,'frontend/dist');
  await mkdir(join(dir,'assets'),{recursive:true});
  await writeFile(join(dir,'index.html'),'test-gourmet');
  await writeFile(join(dir,'assets/file.js'),'test-js');
  const manifest={key:'addon.gourmet',kind:'addon',version:'0.1.1-x-DEV37+a',sourcePath:folder,
    metadata:{coreLine:'x',extensionTarget:{moduleKey:'app.stueberlapp',contract:'stueberl.extension/v1'}},
    frontend:{integration:'iframe',transport:'opaque-rpc-v1',mountPath:mount,publicRoot:'frontend/dist'}};
  row={...manifest,enabled:true,manifestJson:manifest};
  const page=await load();
  assert.equal(page.statusCode,200);assert.equal(page.body,'test-gourmet');
  assert.equal((await load('assets/file.js')).body,'test-js');
  row.enabled=false;assert.equal((await load()).statusCode,404);
  row.enabled=true;row.sourcePath='../other';assert.equal((await load()).statusCode,404);
  row.sourcePath=folder;manifest.frontend.publicRoot='backend';assert.equal((await load()).statusCode,404);
});
