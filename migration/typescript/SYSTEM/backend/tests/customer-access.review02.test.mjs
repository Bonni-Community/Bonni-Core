import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {boundedCustomerJson} from '../dist/core/customer-access/module-customer-access.js';

test('public customer body limits apply to all letter case variants accepted by the Express route',async()=>{
  const app=express();let reached=0;
  app.use(boundedCustomerJson);app.use(express.json({limit:'1mb'}));
  app.post('/api/apps/worksapp/customer/view',(_req,res)=>{reached++;res.json({ok:true});});
  app.post('/api/other',(_req,res)=>res.json({ok:true}));
  app.use((error,_req,res,_next)=>res.status(error.status||500).json({error:'bounded'}));
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  try{
    const headers={'Content-Type':'application/json'},body=JSON.stringify({large:'x'.repeat(270000)});
    for(const route of ['/api/apps/worksapp/customer/view','/API/APPS/WORKSAPP/CUSTOMER/view','/api/apps/WorksApp/Customer/view']){
      const response=await fetch(origin+route,{method:'POST',headers,body});assert.equal(response.status,413,route);
    }
    assert.equal(reached,0);
    assert.equal((await fetch(origin+'/API/APPS/WORKSAPP/CUSTOMER/view',{method:'POST',headers,body:'{}'})).status,200);
    assert.equal(reached,1);
    assert.equal((await fetch(origin+'/api/other',{method:'POST',headers,body})).status,200);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
