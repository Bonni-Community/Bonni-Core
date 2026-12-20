import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {createDynamicModuleRuntime} from '../dist/platform/module-manager/loader/dynamic-module-runtime.js';

const deferred=()=>{let resolve;const promise=new Promise(yes=>resolve=yes);return{promise,resolve}};

for(const replacement of [false,true])test(`an in-flight dispatch skips a module ${replacement?'replaced':'disabled'} while another route awaits`,async()=>{
 const entered=deferred(),release=deferred();let oldCalls=0,newCalls=0;
 const runtime=createDynamicModuleRuntime(async()=>['app.first','app.target']);
 const first=express.Router();first.use(async(req,res,next)=>{entered.resolve();await release.promise;next()});
 const target=express.Router();target.get('/target',(req,res)=>{oldCalls++;res.json({stale:true})});
 await runtime.publish('app.first',first);await runtime.publish('app.target',target);
 const app=express();app.use(runtime.middleware);app.use((req,res)=>res.sendStatus(404));
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const response=fetch(`http://127.0.0.1:${server.address().port}/target`,{signal:AbortSignal.timeout(5000)});
  await entered.promise;
  if(replacement){const next=express.Router();next.get('/target',(req,res)=>{newCalls++;res.json({fresh:true})});await runtime.publish('app.target',next)}
  else await runtime.deactivate('app.target');
  release.resolve();const result=await response;await result.arrayBuffer();
  assert.equal(result.status,404);assert.equal(oldCalls,0);assert.equal(newCalls,0);
  if(replacement){const fresh=await fetch(`http://127.0.0.1:${server.address().port}/target`);assert.equal(fresh.status,200);assert.deepEqual(await fresh.json(),{fresh:true});assert.equal(newCalls,1)}
 }finally{release.resolve();server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});
