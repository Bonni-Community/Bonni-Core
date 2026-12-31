// Local read-only probe; candidate uses the passive update-probe endpoint.
import {request} from 'node:http';
const role=process.env.SYSTEM_SLOT_ROLE;
const expectedVersion=role==='emergency'?process.env.BONNI_CORE_IMAGE_VERSION:process.env.SYSTEM_VERSION;
const target=role==='candidate'?'/api/health/update-probe':'/api/health/ready';
const ok=await new Promise(resolve=>{
 const req=request({host:'127.0.0.1',port:3110,path:target,timeout:3500},res=>{
  let bytes=0;const chunks=[];
  res.on('data',chunk=>{bytes+=chunk.length;if(bytes>65536){res.destroy();resolve(false);}else chunks.push(chunk);});
  res.once('error',()=>resolve(false));res.once('end',()=>{try{const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));resolve(res.statusCode===200&&body.ok===true&&body.runtime?.role===role&&body.runtime?.version===expectedVersion);}catch{resolve(false);}});
 });req.once('timeout',()=>{req.destroy();resolve(false);});req.once('error',()=>resolve(false));req.end();
});process.exitCode=ok?0:1;
