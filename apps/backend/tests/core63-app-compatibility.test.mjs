import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/test?connect_timeout=1";
process.env.MASTER_KEY = randomBytes(32).toString("hex");
process.env.SYSTEM_VERSION = "0.1.22-x-DEV63";
const { planCoreUpgrade: plan, getInstalledModulesCompatibilityForCoreVersion: read } =
  await import("../dist/platform/module-manager/compatibility/module-compatibility.service.js");
const { startLocalSourceUpdateInstallation: start } =
  await import("../dist/system/routes/control-api/update-center/update-center.service.js");
const current = "0.1.22-x-DEV63";
const app = {
  key: "app.consumer", kind: "app", name: "Consumer", version: "0.7.0",
  compatibility: { minimumCoreVersion: "0.1.22-x-DEV9" },
  dependsOn: ["core.request-identity"],
  metadata: { runtimeContract: {
    schemaVersion: "bonni.feature-module-runtime/v2",
    ports: { requestIdentity: "bonni.request-identity/v1" },
  } },
};
function row(m, enabled = true) {
  return { key:m.key, kind:m.kind, version:m.version, name:m.name, installed:true, enabled, manifestJson:structuredClone(m) };
}
test("a Core-only update keeps package versions, disabled state and data structures untouched", () => {
  const inactive = { ...app, key:"addon.dormant",kind:"addon",dependsOn:["unused"], compatibility:{ maximumCoreVersion:"0.1.0" } };
  const old = { ...row({ ...app, key:"app.deleted" }, false), installed:false, status:"deleted" };
  const rows = [row(app),row(inactive,false),old];
  const before = structuredClone(rows);
  for (const target of [current,"0.1.22-x-DEV100","0.1.23"]) {
    const result = plan(target,rows,[app]);
    assert.equal(result.ok,true);
    assert.deepEqual(result.modules.map(m=>[m.key,m.version,m.state]),[
      ["app.consumer","0.7.0","unchanged"],["addon.dormant","0.7.0","inactive"],
    ]);
  }
  assert.deepEqual(rows,before);
});
test("missing and different packages never stand in for the installed version",()=>{
  for (const broken of [[],[app,app],[{...app,version:"0.7.1"}],[{...app,dependsOn:[]}],[{...app,compatibility:{}}]]) {
    assert.equal(plan(current,[row(app)],broken).incompatible[0]?.key,app.key);
  }
  assert.equal(plan(current,[row(app)],[app,{...app,key:"app.uninstalled"}]).modules.length,1);
});
test("only installed and enabled providers satisfy the contract, in any discovery order",()=>{
  const consumer={...app,dependsOn:[...app.dependsOn,"receipt.classify"]};
  const first={key:"addon.legacy",kind:"addon",version:"0.5.0",provides:["receipt.classify"]};
  const second={...first,key:"addon.current"};
  const manifests=[consumer,first,second];
  const rows = [row(consumer),row(first,false)];
  assert.equal(plan(current,rows,manifests).ok,false);
  assert.equal(plan(current,[...rows,row(second)],manifests).modules[0].compatibility.dependencies.at(-1).providerKey,second.key);
  assert.equal(plan(current,[...rows,row(second)],manifests).ok,true);
});
test("unknown APIs, missing grants, old main Stüberl, arbitrary pins and future minima stop a switch",()=>{
  for (const changes of [
    {metadata:{runtimeContract:{...app.metadata.runtimeContract,ports:{requestIdentity:"bonni.request-identity/v9"}}}},
    {metadata:{runtimeContract:{schemaVersion:"other/v1",ports:{}}}},
    {metadata:{hubProducts:{contractVersion:"hub.products/v8"}}},
    {dependsOn:[]},{dependsOn:["core.missing",...app.dependsOn]},
    {key:"app.stueberlapp"},
    {compatibility:{minimumCoreVersion:"0.1.22-x-DEV100"}},
    {compatibility:{maximumCoreVersion:"0.1.22-x-DEV62"}},
    {key:"app.worksapp",version:"0.0.1+a-DEV56",compatibility:{minimumCoreVersion:"0.1.22-x-DEV38",maximumCoreVersion:"0.1.22-x-DEV38"}},
    {key:"addon.bonni-network",version:"0.0.1-dev.32",compatibility:{minimumCoreVersion:"0.1.22-x-DEV40",maximumCoreVersion:"0.1.22-x-DEV40"}},
  ]) {
    const module={...app,...changes};
    const result=plan(current,[row(module)],[module]);
    assert.equal(result.ok,false,JSON.stringify(changes));
    assert.equal(result.modules[0].state,"blocked");
    assert.ok(result.incompatible[0].reasons.length);
  }
});
test("an unreadable registry blocks without publishing database details", async()=>{
  const result=await read(current);
  assert.equal(result.ok,false);
  assert.equal(result.incompatible[0].key,"core.module-registry");
  assert.doesNotMatch(JSON.stringify(result),/test:test|postgresql|127\.0\.0\.1/);
});
const receipt = {updateId:"core-update",manifestSha256:"b".repeat(64)};
async function tryLocal(blockAt, managed = false) {
  const events=[];
  let checks=0,reason;
  const components=[{path:"SYSTEM/backend"}];
  if(managed) components.push({path:"SYSTEM/app/kontorapp"});
  const result=await start(receipt,{
    getStatus:async()=>({...receipt,state:"available",updateAvailable:true,components,to:{coreVersion:current},
      runner:{available:true,instanceId:"runner1",monitor:{available:true,origin:"http://localhost"}}}),
    checkModules:async (target,options)=>{
      assert.equal(target,current);
      assert.equal(options.replacesKontor,managed);
      events.push("check");
      return plan(target,[row(app)],++checks===blockAt?[]:[app],options);
    },
    createBackup:async data=>{events.push("backup");reason=data.reason;return {ok:true,backup:{id:"backup"}}},
    validateBackup:async id=>{events.push("validate");return {ok:true,id,backup:{id,reason}}},
    queue:async()=>{events.push("queue");return {ok:true}},
  });
  return {result,events};
}
test("local switch checks before backup and catches registry changes before queueing",async()=>{
  for (const step of [1,2]) {
    const {events,result}=await tryLocal(step);
    assert.equal(result.error,"CORE_MODULE_INCOMPATIBLE");
    assert.deepEqual(events,step===1?["check"]:["check","backup","validate","check"]);
  }
  for(const mixed of [true,false]){
    const {events,result}=await tryLocal(0,mixed);
    assert.equal(result.ok,true);
    assert.deepEqual(events,["check","backup","validate","check","queue"]);
  }
});
