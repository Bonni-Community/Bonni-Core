import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {bindRuntimeDependencies} from '../dist/platform/module-manager/loader/x-runtime-dependencies.js';

test('a detached SYSTEM inherits only reviewed dependencies in its own backend', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'bonni-external-'));
  const previous = process.env.BONNI_MODULE_PACKAGE_ROOT;
  process.env.BONNI_MODULE_PACKAGE_ROOT = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.BONNI_MODULE_PACKAGE_ROOT;
    else process.env.BONNI_MODULE_PACKAGE_ROOT = previous;
    await rm(root,{force:true,recursive:true});
  });
  const key = 'addon.hub', installPath = 'addons/hub', backendEntry = 'backend/dist/registerModule.js';
  const base = path.join(root,installPath);
  const entryPath = path.join(base,backendEntry);
  const manifest = {
    key,kind:'addon',sourcePath:installPath,backend:{entry:backendEntry},
    compatibility:{minimumCoreVersion:'0.1.22-x-DEV.28'},
    metadata:{database:{mode:'scoped-v1',domain:'hub'}},
  };
  const entry = {installPath,backendEntry,entryPath};
  const version = '0.1.22-x-DEV.100';
  await mkdir(path.dirname(entryPath),{recursive:true});
  await writeFile(path.join(base,'package.json'),'{"type":"module"}');
  const local = path.join(base, 'backend/node_modules/@nestjs/common');
  await mkdir(local,{recursive:true});
  await writeFile(path.join(local, 'package.json'),'{"type":"module","exports":"./index.js"}');
  await writeFile(path.join(local, 'index.js'),'export const origin = "package";');
  const source = 'export const load = name => import(name);';
  await writeFile(entryPath,source);
  await writeFile(path.join(base,'outside.mjs'),source);
  const app = await import(pathToFileURL(entryPath));
  const other = await import(pathToFileURL(path.join(base,'outside.mjs')));
  const missing = {code:'ERR_MODULE_NOT_FOUND'};
  assert.equal(await bindRuntimeDependencies(key,manifest,entry,'0.1.22'),undefined);
  assert.equal(await bindRuntimeDependencies(key,manifest,entry,'0.1.25'),undefined);
  assert.equal(await bindRuntimeDependencies(key,{...manifest,sourcePath:'addons/other'},entry,version),undefined);
  assert.equal(await bindRuntimeDependencies(key,{...manifest,metadata:{}},entry,version),undefined);
  await assert.rejects(app.load('reflect-metadata'),missing);
  for (const [target, consumer] of [[version,manifest],['0.1.24',manifest],
    ['0.1.24',{...manifest,compatibility:{minimumCoreVersion:'0.1.24'}}]]) {
    const hook = await bindRuntimeDependencies(key,consumer,entry,target);
    assert.ok(hook, target);
    try {
      assert.equal((await app.load('@nestjs/common')).origin,'package');
      await app.load('reflect-metadata');
      await assert.rejects(app.load('zod'),missing);
      await assert.rejects(other.load('@nestjs/core'),missing);
    } finally { hook.deregister(); }
  }
  assert.equal(await bindRuntimeDependencies(key,{...manifest,compatibility:{minimumCoreVersion:'0.1.25'}},entry,'0.1.24'),undefined);
  await assert.rejects(app.load('@nestjs/core'),missing);
  await rm(entryPath);
  await symlink(path.join(base,'outside.mjs'),entryPath);
  await assert.rejects(bindRuntimeDependencies(key,manifest,entry,version), /MODULE_RUNTIME_ENTRY_OUTSIDE_PACKAGE/);
});
