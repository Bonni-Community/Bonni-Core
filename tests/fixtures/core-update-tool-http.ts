/** Actual Core controllers and Serververwaltung registration on a private native HTTP surface.
 * The edge identity is synthetic; it uses the real read-only Core identity port.
 * This fixture is never imported by the production runtime. */
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {once} from 'node:events';

const root=process.env.BONNI_PROGRAM_ROOT!,addon=process.env.BONNI_UPDATE_TOOL_ADDON_ROOT!;
assert.ok(path.isAbsolute(root)&&path.isAbsolute(addon));
const load=(relative:string)=>import(pathToFileURL(path.join(root,relative)).href);
const [{default:coreHttp},identityContext,{createModuleRequestIdentityRuntime},native,backend]=await Promise.all([
 load('packages/http/dist/index.js'),
 load('apps/backend/dist/platform/auth/request-identity/request-identity-context.js'),
 load('apps/backend/dist/platform/auth/request-identity/module-request-identity-runtime.js'),
 load('apps/backend/dist/system/routes/control-api/update-center/update-center.routes.js'),
 load('apps/backend/dist/core/database/database.js'),
]);
const {registerModule}=await import(pathToFileURL(path.join(addon,'core-addon/backend/registerModule.mjs')).href);
const {listInstalledModulesStrict}=await load('apps/backend/dist/platform/module-manager/registry/index.js');
const installed=await listInstalledModulesStrict(),expectedRows=Number(process.env.BONNI_UPDATE_TOOL_EXPECTED_REGISTRY_ROWS);assert.ok(Number.isSafeInteger(expectedRows)&&expectedRows>=0);assert.equal(installed.length,expectedRows,'strict registry query must see the actual fixture rows');assert.ok(installed.every((entry:any)=>entry.installed===false),'only historical uninstalled/deleted fixture rows may remain on worker restart');
const token=process.env.BONNI_UPDATE_TOOL_TOKEN!,ingress=process.env.BONNI_PRIVATE_INGRESS_KEY!;
assert.match(token,/^[^\s]{20,20000}$/u);assert.match(ingress,/^[a-f0-9]{64}$/u);
const administrator={type:'ADMIN',accountId:'update-tool-admin',loginName:'Synthetic update test',roles:['admin'],permissions:['SYSTEM_ADMIN'],allowedApps:[],personId:null,memberId:null,credentialRevision:1};
const member={...administrator,type:'MEMBER',roles:[],permissions:[]};
const surface=coreHttp();
surface.use((req:any,_res:any,next:()=>void)=>identityContext.runWithVerifiedRequestIdentity(
 req.headers.authorization==='Bearer '+token?administrator:req.headers.authorization==='Bearer '+token+'-member'?member:null,next));
surface.use(coreHttp.json({limit:'16kb'}));
surface.use('/api/system/update-center',(req:any,res:any,next:()=>void)=>{
 const actor=identityContext.getVerifiedRequestIdentity();
 if(actor?.type!=='ADMIN'||!actor.permissions.includes('SYSTEM_ADMIN'))return res.status(actor?403:401).json({ok:false,error:'SYSTEM_ADMIN_REQUIRED'});
 next();
});
surface.use('/api/system/update-center',native.systemUpdateCenterRouter);
const server=surface.listen(Number(process.env.BONNI_UPDATE_TOOL_PORT||0),'127.0.0.1');
await once(server,'listening');
const origin='http://127.0.0.1:'+server.address().port;
process.env.BONNI_CORE_INTERNAL_URL=origin;
const identityPort=createModuleRequestIdentityRuntime('addon.bonni-network',[{key:'root',usage:'local'}]);
const dispose=await registerModule({app:surface,module:{key:'addon.bonni-network'},services:{requestIdentity:identityPort},
 // The manager plane is deliberately offline: a Core update must not turn into an Agent shell command.
 managerClient:{async heartbeat(){throw Error('UNRELATED_MANAGER_OFFLINE');},async request(){throw Error('UNEXPECTED_MANAGER_COMMAND');},async dispose(){}},
});
let stopping=false;
async function close(){if(stopping)return;stopping=true;await dispose();server.closeAllConnections();await new Promise<void>(resolve=>server.close(resolve));await backend.disconnectPrismaClients();process.exitCode=0;process.disconnect?.();}
process.on('message',message=>{if(message==='close')void close();});process.on('SIGTERM',()=>void close());
process.send?.({ready:true,origin,version:process.env.SYSTEM_VERSION,nativeControllers:surface.locals.nativeControllerCount,registryRows:installed.length});
