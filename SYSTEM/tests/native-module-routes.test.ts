import assert from 'node:assert/strict';
import {test} from 'node:test';
import http,{collectRoutes} from '@bonni/core-http';
const {createDynamicModuleRuntime}=await import('../apps/backend/dist/platform/module-manager/loader/dynamic-module-runtime.js');
test('enabled feature module routes produce native Nest metadata and disappear on deactivation',async()=>{
 const runtime=createDynamicModuleRuntime(async()=>['app.synthetic']);
 const feature=http.Router(),nested=http.Router();nested.post('/:id/book',(_req,res)=>res.json({ok:true}));feature.use('/api/apps/synthetic',nested);
 await runtime.publish('app.synthetic',feature);
 const surface=http();surface.use(runtime.middleware);
 assert.deepEqual(collectRoutes(surface),[{method:'POST',path:'/api/apps/synthetic/:id/book'}]);
 await runtime.deactivate('app.synthetic');assert.deepEqual(collectRoutes(surface),[]);
});
