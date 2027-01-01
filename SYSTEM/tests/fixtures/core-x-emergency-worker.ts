/** Test-only fixed service→loopback transport mapping; never loaded by Core. */
import {CORE_INTEGRITY_RECEIPT} from '../../apps/backend/dist/system/integrity/core-integrity-bootstrap.js';
import net from 'node:net';
const original=net.Socket.prototype.connect;let unexpectedNetwork=0;
net.Socket.prototype.connect=function(this:net.Socket,...args:any[]){
 if(args[0]&&typeof args[0]==='object'&&args[0].host==='database'&&Number(args[0].port)===5432)args[0]={...args[0],host:'127.0.0.1',port:Number(process.env.BONNI_TEST_DB_PORT)};
 else if(args[1]==='database'&&Number(args[0])===5432){args[0]=Number(process.env.BONNI_TEST_DB_PORT);args[1]='127.0.0.1';}
 const host=typeof args[0]==='object'?args[0]?.host:args[1],port=Number(typeof args[0]==='object'?args[0]?.port:args[0]);
 if(host&&!(host==='127.0.0.1'&&[Number(process.env.BONNI_TEST_DB_PORT),Number(process.env.PORT)].includes(port)))unexpectedNetwork++;
 return Reflect.apply(original,this,args as any);
} as typeof original;
const {prepareManagedEmergency}=await import(new URL('../../apps/backend/scripts/runtime/core-x-emergency-lib.mjs',import.meta.url).href);
await prepareManagedEmergency({sourceRoot:process.env.BONNI_TEST_SOURCE,stateRoot:process.env.BONNI_TEST_STATE,masterKey:process.env.BONNI_TEST_MASTER});
await import(new URL('../../apps/backend/dist/system/server/redundant-server.js',import.meta.url).href);
for(let tries=0;tries<200;tries++){
 try{const response=await fetch('http://127.0.0.1:'+process.env.PORT+'/api/health/ready');const body=await response.json() as any;if(response.ok&&body.state==='ready'){const db=await import(new URL('../../apps/backend/dist/core/database/database.js',import.meta.url).href);process.send?.({ready:true,version:CORE_INTEGRITY_RECEIPT.version,mirrorDomains:Object.keys(db.getDatabaseMirrorStatus().domains).length,unexpectedNetwork});break;}}catch{}
 await new Promise(resolve=>setTimeout(resolve,30));
}
