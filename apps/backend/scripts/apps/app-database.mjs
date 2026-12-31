import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {readFile,sha256,fail,plainDirectory} from './app-package.mjs';

export async function readAppDatabase(appRoot,appId) {
  if(appId==='HUB')return (await import('./hub-addon-database.mjs')).readHubAddonDatabase(appRoot);
  const data=JSON.parse(await readFile(path.join(appRoot,'APP-DATABASE.json')));
  if(data.schema!=='bonni.app-database/v1'||data.appId!==appId||(appId==='STUEBERLAPP'?data.domain!=='stueberl':appId==='KONTORAPP'?data.domain!=='kontor':appId==='RESSORTAPP'?data.domain!=='ressort':true)
    ||data.prismaVersion!=='6.19.3'||data.client!=='database/client/index.js')fail('APP_DATABASE_PACKAGE_INVALID');
  const sql=await readFile(path.join(appRoot,'database/install.sql'));
  const models=await readFile(path.join(appRoot,'database/models.prisma'));
  if(sha256(sql)!==data.sqlSha256||sha256(models)!==data.modelsSha256)fail('APP_DATABASE_PACKAGE_CHANGED');
  return {...data,sql:sql.toString('utf8')};
}
export async function loadAppClient(appRoot,data) {
  const root=path.join(appRoot,'database/client');await plainDirectory(root);
  const require=createRequire(path.join(root,'index.js'));
  for(const key of Object.keys(require.cache))if(key.startsWith(root+path.sep))delete require.cache[key];
  const client=require('./index.js');
  if(typeof client.PrismaClient!=='function'||client.Prisma?.prismaVersion?.client!==data.prismaVersion
    ||!Array.isArray(client.Prisma?.dmmf?.datamodel?.models))fail('APP_DATABASE_CLIENT_INVALID');
  return client;
}
// Only empty app schemas are initialized. A different existing schema needs
// an explicit migration package; there is no db-push or accept-data-loss path.
export async function prepareAppSchema({client,data}) {
  if(typeof data.domain!=='string'||!/^[a-z][a-z0-9_]{0,31}$/.test(data.domain)||['core','public','people','privacy','organization','pg_catalog','information_schema'].includes(data.domain))fail('APP_DATABASE_DOMAIN_DENIED');
  const schema='"'+data.domain+'"',markerTable=schema+'._bonni_app_schema';
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '1s'");
    await client.query("SET LOCAL statement_timeout = '120s'");
    await client.query('SELECT pg_advisory_xact_lock($1)',[1729616701]);
    const marker=await client.query('SELECT to_regclass($1) AS name',[markerTable]);
    if(marker.rows[0]?.name) {
      const saved=await client.query('SELECT hash FROM '+markerTable+' WHERE id = 1');
      if(saved.rows.length!==1||saved.rows[0].hash!==data.modelsSha256)fail('APP_DATABASE_MIGRATION_REQUIRED');
      await client.query('COMMIT');return {initialized:false};
    }
    const occupied=await client.query('SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid WHERE n.nspname=$1 LIMIT 1',[data.domain]);
    if(occupied.rows.length)fail('APP_DATABASE_MIGRATION_REQUIRED');
    await client.query('CREATE SCHEMA IF NOT EXISTS '+schema);
    await client.query('REVOKE ALL ON SCHEMA '+schema+' FROM PUBLIC');
    await client.query('SET LOCAL search_path TO '+schema);
    await client.query(data.sql);
    await client.query('CREATE TABLE '+markerTable+' (id integer PRIMARY KEY CHECK (id=1), hash text NOT NULL)');
    await client.query('INSERT INTO '+markerTable+' (id,hash) VALUES (1,$1)',[data.modelsSha256]);
    await client.query('COMMIT');return {initialized:true};
  } catch(error) {await client.query('ROLLBACK').catch(()=>{});throw error;}
}

function isKontorInstallSql(sql) {
  if(typeof sql!=='string'||!sql.trim()||sql.length>4*1024*1024)return false;
  const commands=sql.trim().split(/^-- (?:CreateTable|CreateEnum|CreateIndex|AddForeignKey)[ \t]*\r?$/m);
  if(commands.length<2||commands.length>5000||commands.shift().trim())return false;
  return commands.every(chunk=>{
    const stmt=chunk.trim();
    if(!/^(?:CREATE TABLE "Kontor[A-Za-z0-9_]+" \(|CREATE TYPE "Kontor[A-Za-z0-9_]+" AS ENUM \(|CREATE (?:UNIQUE )?INDEX "[A-Za-z0-9_]+" ON "Kontor[A-Za-z0-9_]+"[ (]|ALTER TABLE "Kontor[A-Za-z0-9_]+" ADD CONSTRAINT "[A-Za-z0-9_]+" FOREIGN KEY \()/.test(stmt))return false;
    const masked=stmt.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g,'_');
    return /^[^;]+;$/.test(masked)&&!/["'$\\]|\/\*|--|\.\s*[_A-Za-z]|[_A-Za-z]\s*\.|\b(?:EXECUTE|COPY|CALL|TRUNCATE|DROP|GRANT|REVOKE|SELECT|REFERENCES\s+pg_)\b/i.test(masked);
  });
}

export async function prepareKontorSchema({client,data,tables}) {
  if(data?.appId!=='KONTORAPP'||data.domain!=='kontor'||!/^[a-f0-9]{64}$/.test(data.modelsSha256)
    ||typeof data.sql!=='string'||!data.sql.trim()||!Array.isArray(tables)||!tables.length||tables.length>1024
    ||tables.some(name=>typeof name!=='string'||!/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(name)))
    fail('APP_DATABASE_DECLARATION_INVALID');
  if(!isKontorInstallSql(data.sql))fail('APP_DATABASE_SQL_NOT_ISOLATED');
  const domain='kontor',marker='"kontor"._bonni_app_schema';
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL lock_timeout = '1s'");
    await client.query("SET LOCAL statement_timeout = '120s'");
    await client.query('SELECT pg_advisory_xact_lock($1)',[1729616701]);
    const recorded=await client.query('SELECT to_regclass($1) AS name',[marker]);
    if(recorded.rows[0]?.name) {
      const saved=await client.query('SELECT hash FROM '+marker+' WHERE id = 1');
      if(saved.rows.length!==1||saved.rows[0].hash!==data.modelsSha256)fail('APP_DATABASE_MIGRATION_REQUIRED');
      await client.query('COMMIT');return {initialized:false};
    }
    // An unmarked legacy or partial schema must never be adopted as empty.
    const occupied=await client.query('SELECT (EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 OR (n.nspname=\'public\' AND c.relname=ANY($2::text[]))) OR EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=$1) OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1)) AS occupied',[domain,tables]);
    if(occupied.rows.length!==1||occupied.rows[0].occupied!==false)fail('APP_DATABASE_MIGRATION_REQUIRED');
    const namespace=await client.query('SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname=$1',[domain]);
    const roles=await client.query('SELECT rolname FROM pg_roles WHERE rolname=ANY($1::text[])',[['kontor_owner','kontor_user']]);
    const isolated=roles.rows.length===2;
    if((roles.rows.length!==0&&!isolated)||(isolated&&namespace.rows.length&&namespace.rows[0].owner!=='kontor_owner'))
      fail('APP_DATABASE_KONTOR_ROLE_MISMATCH');
    if(!namespace.rows.length)await client.query('CREATE SCHEMA "kontor"'+(isolated?' AUTHORIZATION "kontor_owner"':''));
    if(isolated)await client.query('SET LOCAL ROLE "kontor_owner"');
    await client.query('REVOKE ALL ON SCHEMA "kontor" FROM PUBLIC');
    await client.query('SET LOCAL search_path TO "kontor", pg_temp');
    await client.query(data.sql);
    if(isolated) {
      await client.query('GRANT USAGE ON SCHEMA "kontor" TO "kontor_user"');
      await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "kontor" TO "kontor_user"');
      await client.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "kontor" TO "kontor_user"');
    }
    await client.query('CREATE TABLE '+marker+' (id integer PRIMARY KEY CHECK (id=1), hash text NOT NULL)');
    await client.query('REVOKE ALL ON TABLE '+marker+' FROM PUBLIC');
    if(isolated)await client.query('REVOKE ALL ON TABLE '+marker+' FROM "kontor_user"');
    await client.query('INSERT INTO '+marker+' (id,hash) VALUES (1,$1)',[data.modelsSha256]);
    await client.query('COMMIT');return {initialized:true};
  } catch(error) {await client.query('ROLLBACK').catch(()=>{});throw error;}
}
