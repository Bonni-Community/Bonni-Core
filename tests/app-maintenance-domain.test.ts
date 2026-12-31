import assert from 'node:assert/strict';
import test from 'node:test';
const {kontorDomainPlan,provisionKontorDomain}=await import(new URL('../apps/backend/scripts/apps/provision-kontor-domain.mjs',import.meta.url).href);

const maintenanceDatabaseUrl='postgresql://setup:synthetic-admin@database:5432/bonni_core';
const targets={normal:'postgresql://core_user:synthetic-core@database:5432/bonni_core?schema=core',redundant:'postgresql://core_user:synthetic-core@database:5432/bonni_core_redundant?schema=core'};
const connections={core:{...targets}};

test('maintenance domain planning retains existing encrypted-route credentials and every unrelated route',()=>{
  const saved={...connections,kontor:{normal:'postgresql://kontor_user:keep-this@database:5432/bonni_core?schema=kontor',redundant:'postgresql://kontor_user:keep-this@database:5432/bonni_core_redundant?schema=kontor'}};
  const plan=kontorDomainPlan({maintenanceDatabaseUrl,targets,connections:saved});
  assert.equal(plan.existing,true);assert.deepEqual(plan.routes,saved.kontor);assert.deepEqual(saved.core,targets);
  const fresh=kontorDomainPlan({maintenanceDatabaseUrl,targets,connections});
  assert.equal(fresh.existing,false);
  const normal=new URL(fresh.routes.normal),redundant=new URL(fresh.routes.redundant);
  assert.equal(normal.username,'kontor_user');assert.equal(normal.searchParams.get('schema'),'kontor');
  assert.ok(normal.password.length>=48);assert.equal(normal.password,redundant.password);
});

test('maintenance planning refuses another cluster, cross-domain routes and incomplete credentials before SQL',()=>{
  for(const changed of [
    {targets:{...targets,normal:targets.normal.replace('database:','foreign:')}},
    {targets:{...targets,redundant:targets.normal}},
    {connections:{...connections,kontor:{normal:targets.normal,redundant:targets.redundant}}},
    {connections:{...connections,kontor:{normal:'postgresql://kontor_user:x@database/bonni_core?schema=kontor'}}},
  ])assert.throws(()=>kontorDomainPlan({maintenanceDatabaseUrl,targets,connections,...changed}));
});

function fixture(roles:Record<string,unknown>[]=[]){
  const events:{url:string,sql:string}[]=[];
  const createClient=(url:string)=>({
    connect:async()=>{},end:async()=>{},
    query:async(sql:string)=>{
      events.push({url,sql});
      if(sql.startsWith('SELECT rolname,'))return {rows:roles};
      if(sql==='SELECT current_user AS role')return {rows:[{role:'setup'}]};
      if(sql.startsWith('SELECT has_schema_privilege'))return {rows:[{can_create:false,core_access:false}]};
      return {rows:[]};
    },
  });
  return {events,createClient};
}

test('first maintenance provision persists new identity, uses existing schema/mirror callbacks and leaves runtime without DDL',async()=>{
  const f=fixture();let persisted:typeof connections&{kontor?:{normal:string,redundant:string}}|undefined;
  let schemas=0,mirrors=0;
  await provisionKontorDomain({maintenanceDatabaseUrl,targets,connections,
    persistConnections:async(value:typeof persisted)=>{persisted=value;},
    prepareSchema:async()=>{schemas++;},installMirror:async()=>{mirrors++;},createClient:f.createClient});
  assert.ok(persisted?.kontor);assert.deepEqual(persisted.core,connections.core);
  assert.equal(schemas,2);assert.equal(mirrors,2);
  assert.equal(f.events.filter(event=>event.sql.startsWith('CREATE ROLE')).length,2);
  assert.ok(f.events.some(event=>new URL(event.url).username==='kontor_user'&&event.sql==='SELECT 1'));
  assert.ok(!f.events.some(event=>/GRANT.*(?:CREATE|kontor_owner).*TO "kontor_user"/u.test(event.sql)));
});

test('unmanaged existing roles stop provisioning without adopting credentials or running app DDL',async()=>{
  const f=fixture([{rolname:'kontor_user',rolcanlogin:true,rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false}]);
  let mutations=0;
  await assert.rejects(provisionKontorDomain({maintenanceDatabaseUrl,targets,connections,
    persistConnections:async()=>{mutations++;},prepareSchema:async()=>{mutations++;},installMirror:async()=>{mutations++;},createClient:f.createClient}),{code:'APP_DATABASE_ROUTING_MIGRATION_REQUIRED'});
  assert.equal(mutations,0);assert.ok(!f.events.some(event=>event.sql.startsWith('CREATE ROLE')));
});
