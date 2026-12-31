import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectBarOpenTabsRealtime } from '../apps/frontend/src/system/feature-modules/barOpenTabsRealtime.js';
const flush=()=>new Promise<void>(done=>setImmediate(done));
test('online reconnect retires the previous socket; its late close must not create another connection',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const listeners=new Map<string,Function>(),sockets:any[]=[];
  const target:any={location:{href:'https://bonni.test/'},navigator:{onLine:true},addEventListener:(k:string,v:Function)=>listeners.set(k,v),removeEventListener:(k:string)=>listeners.delete(k)};
  class Socket {onopen?:()=>void;onclose?:()=>void;onerror?:()=>void;onmessage?:()=>void;constructor(){sockets.push(this);}close(){}}
  const connection=connectBarOpenTabsRealtime({token:'private',target,Socket:Socket as any,fetcher:async()=>new Response(JSON.stringify({ticket:'a'.repeat(43),path:'/api/realtime/stueberl/v2',leaseMs:30000,protocol:'bonni.v2'}),{status:200}),onSnapshot(){}});
  try {await flush();assert.equal(sockets.length,1);listeners.get('online')!();await flush();assert.equal(sockets.length,2);sockets[0].onclose();t.mock.timers.tick(1000);await flush();assert.equal(sockets.length,2);}
  finally{connection.close();}
});
