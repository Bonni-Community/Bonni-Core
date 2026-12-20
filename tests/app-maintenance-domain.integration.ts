import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {installMirrorJournal,assertMirrorJournal} from '../apps/backend/src/core/database/mirror-journal.ts';
const {provisionKontorDomain}=await import(new URL('../apps/backend/scripts/apps/provision-kontor-domain.mjs',import.meta.url).href);
const {prepareKontorSchema}=await import(new URL('../apps/backend/scripts/apps/app-database.mjs',import.meta.url).href);

test('one-shot domain preparation creates real isolated runtime access and preserves rows/credentials on retry',async()=>{
  const maintenanceDatabaseUrl=process.env.BONNI_MIRROR_TEST_DATABASE_URL;
  assert.ok(maintenanceDatabaseUrl,'Run using tools/test-mirror-journal.ts with its disposable PostgreSQL cluster');
  const admin=new URL(maintenanceDatabaseUrl),replica=new URL(admin);replica.pathname+='_redundant';
  const cluster=new pg.Client({connectionString:admin.href});await cluster.connect();
  try {await cluster.query('CREATE DATABASE "'+replica.pathname.slice(1)+'"');}finally{await cluster.end();}
  for(const url of [admin,replica]) {
    const client=new pg.Client({connectionString:url.href});await client.connect();
    try {await client.query('CREATE SCHEMA IF NOT EXISTS core');await client.query('REVOKE ALL ON SCHEMA core FROM PUBLIC');}
    finally{await client.end();}
  }
  const targets={normal:admin.href,redundant:replica.href};
  let connections:Record<string,{normal:string,redundant:string}>={core:{...targets}};
  const sql='-- CreateTable\nCREATE TABLE "KontorInstallFixture" ("id" TEXT NOT NULL, "value" TEXT NOT NULL, CONSTRAINT "KontorInstallFixture_pkey" PRIMARY KEY ("id"));\n';
  const data={appId:'KONTORAPP',domain:'kontor',modelsSha256:createHash('sha256').update('synthetic-install-model').digest('hex'),sql};
  const prepare=()=>provisionKontorDomain({maintenanceDatabaseUrl,targets,connections,
    persistConnections:async(value:typeof connections)=>{connections=value;},
    prepareSchema:(client:pg.Client)=>prepareKontorSchema({client,data,tables:['KontorInstallFixture']}),installMirror:installMirrorJournal});
  await prepare();
  const saved=structuredClone(connections);
  const runtime=new pg.Pool({connectionString:connections.kontor!.normal});
  try {
    const rights=await runtime.query("SELECT has_schema_privilege(current_user,'kontor','CREATE') AS ddl,has_schema_privilege(current_user,'core','USAGE') AS core");
    assert.deepEqual(rights.rows,[{ddl:false,core:false}]);
    await assert.rejects(runtime.query('CREATE TABLE kontor.denied (id integer)'),{code:'42501'});
    await assert.rejects(runtime.query('SELECT * FROM kontor._bonni_app_schema'),{code:'42501'});
    await runtime.query('INSERT INTO kontor."KontorInstallFixture" (id,value) VALUES ($1,$2)',['fixture','preserved']);
    await assertMirrorJournal(runtime,'kontor');
    await prepare();assert.deepEqual(connections,saved);
    assert.deepEqual((await runtime.query('SELECT value FROM kontor."KontorInstallFixture" WHERE id=$1',['fixture'])).rows,[{value:'preserved'}]);
    data.modelsSha256='f'.repeat(64);
    await assert.rejects(prepare(),{code:'APP_DATABASE_MIGRATION_REQUIRED'});
    assert.deepEqual(connections,saved);
    assert.equal((await runtime.query('SELECT count(*)::int AS n FROM kontor."KontorInstallFixture"')).rows[0].n,1);
  }finally{await runtime.end();}
});
