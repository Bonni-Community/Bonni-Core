import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const filename=new URL('../apps/backend/src/platform/security/control/emergency-backend/emergency-backend-control.service.ts',import.meta.url);
const source=await readFile(filename,'utf8');
const tree=ts.createSourceFile(filename.pathname,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
function declarations(names:string[]){
 return ts.transpileModule(names.map(name=>{
  const node=tree.statements.find(value=>ts.isFunctionDeclaration(value)&&value.name?.text===name);
  assert.ok(node,`actual production declaration ${name}`);
  return node.getText(tree).replace(/^export\s+/,'');
 }).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
}
const dispatch=declarations(['legacyEmergencyProcessAllowed','cancelledStartResult','startEmergencyBackend','restartEmergencyBackend','clearEmergencyAutoStartSchedule','scheduleEmergencyAutoStartLocked','scheduleEmergencyAutoStart']);
function fixture(profile?:string){
 const environment:NodeJS.ProcessEnv={};if(profile!==undefined)environment.BONNI_UPDATE_DEPLOYMENT_PROFILE=profile;
 const counters={configReads:0,spawns:0,stops:0,cleared:0};let enabled=true,autoStart=true,callback:(()=>void)|undefined;
 const api=new Function('process','readEmergencyControlConfig','getEmergencyHealth','withEmergencyLifecycleLock','startEmergencyBackendLocked','stopEmergencyBackendLocked','setTimeout','clearTimeout','logger',`
  let lifecycleGeneration=0,localShutdownHold=false,scheduledAutoStart=null,autoStartScheduledFor=null;
  ${dispatch}
  return {startEmergencyBackend,restartEmergencyBackend,scheduleEmergencyAutoStart};
 `)(
  {env:environment},async()=>{counters.configReads++;return {enabled,autoStart,autoStartDelayMs:1};},
  async()=>({reachable:false}),async(task:()=>unknown)=>task(),
  async()=>{counters.spawns++;return {started:true};},async()=>{counters.stops++;},
  (task:()=>void)=>{callback=task;return {};},()=>{counters.cleared++;},
  {error:()=>assert.fail('unexpected autostart failure')},
 ) as {startEmergencyBackend:(reason?:string)=>Promise<{started:boolean;reason?:string}>,restartEmergencyBackend:(reason?:string)=>Promise<{started:boolean;reason?:string}>,scheduleEmergencyAutoStart:(reason?:string)=>Promise<{scheduled:boolean;reason?:string}>};
 return {api,counters,environment,configure:(options:{enabled?:boolean;autoStart?:boolean})=>{enabled=options.enabled??enabled;autoStart=options.autoStart??autoStart;},fire:async()=>{assert.ok(callback,'actual scheduler armed a callback');callback();await new Promise<void>(resolve=>setImmediate(resolve));}};
}

test('managed Active never schedules, starts, or restarts its legacy Emergency process',async()=>{
 const {api,counters}=fixture('core-x-managed/v1');
 assert.deepEqual(await api.scheduleEmergencyAutoStart(),{scheduled:false,reason:'EMERGENCY_MANAGED_BY_RUNNER'});
 assert.equal((await api.startEmergencyBackend()).reason,'EMERGENCY_MANAGED_BY_RUNNER');
 assert.equal((await api.restartEmergencyBackend()).reason,'EMERGENCY_MANAGED_BY_RUNNER');
 assert.deepEqual(counters,{configReads:0,spawns:0,stops:0,cleared:0});
});

test('an already armed actual legacy autostart callback cannot fork after managed profile selection',async()=>{
 const f=fixture();assert.equal((await f.api.scheduleEmergencyAutoStart()).scheduled,true);
 f.environment.BONNI_UPDATE_DEPLOYMENT_PROFILE='core-x-managed/v1';await f.fire();
 assert.equal(f.counters.spawns,0);
});

test('legacy autostart callback and manual lifecycle remain available without a managed profile',async()=>{
 const f=fixture();assert.equal((await f.api.scheduleEmergencyAutoStart()).scheduled,true);await f.fire();
 assert.equal(f.counters.spawns,1);assert.equal((await f.api.startEmergencyBackend()).started,true);
 assert.equal((await f.api.restartEmergencyBackend()).started,true);assert.equal(f.counters.spawns,3);assert.equal(f.counters.stops,1);
 f.configure({enabled:false});assert.equal((await f.api.scheduleEmergencyAutoStart()).reason,'EMERGENCY_DISABLED');
 f.configure({enabled:true,autoStart:false});assert.equal((await f.api.scheduleEmergencyAutoStart()).reason,'AUTOSTART_DISABLED');
 assert.equal(f.counters.spawns,3);
});

test('unknown deployment profiles fail closed at the actual public lifecycle entry points',()=>{
 const {api,counters}=fixture('unreviewed-profile');
 for(const action of [api.scheduleEmergencyAutoStart,api.startEmergencyBackend,api.restartEmergencyBackend])assert.throws(()=>action(),{message:'UPDATE_DEPLOYMENT_PROFILE_UNSUPPORTED'});
 assert.equal(counters.configReads,0);assert.equal(counters.spawns,0);
});

test('the actual private fork implementation independently blocks managed execution before config access',async()=>{
 const code=declarations(['legacyEmergencyProcessAllowed','cancelledStartResult','startEmergencyBackendLocked']);
 const start=new Function('process',`${code}\nreturn startEmergencyBackendLocked;`)({env:{BONNI_UPDATE_DEPLOYMENT_PROFILE:'core-x-managed/v1'}}) as (reason:string,generation:number)=>Promise<{started:boolean;spawned:boolean;reason:string}>;
 const result=await start('private-guard',0);
 assert.equal(result.started,false);assert.equal(result.spawned,false);assert.equal(result.reason,'EMERGENCY_MANAGED_BY_RUNNER');
});
