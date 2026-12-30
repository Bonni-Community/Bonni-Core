import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
const load=(name:string)=>import(new URL(name,import.meta.url).href);
const {assertEmergencyReaderPrivileges}=await load('../apps/backend/scripts/runtime/core-x-emergency-lib.mjs');
for(const major of [16,18])test('PG'+major+' emergency reader has no DML, DDL, foreign, function or grant authority',async()=>{
 const fixture=await load(major===16?'./fixtures/pg16-candidate-runtime.mjs':'./fixtures/pg18-managed-runtime.mjs'),server=await (major===16?fixture.createPg16TestServer:fixture.createPg18TestServer)({prefix:'bonni-reader-acl-'+major+'-'});
 try{
  const admin=await server.connect();await admin.query('CREATE DATABASE reader_acl');const db=await server.connect('reader_acl');await db.query(`CREATE ROLE core_emergency_reader LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${server.password}';ALTER ROLE core_emergency_reader SET default_transaction_read_only=on;CREATE SCHEMA core;CREATE SCHEMA people;CREATE TABLE core.records(id INT,value TEXT);CREATE TABLE people.records(id INT);INSERT INTO core.records VALUES(1,'saved');GRANT USAGE ON SCHEMA core TO core_emergency_reader;GRANT SELECT ON core.records TO core_emergency_reader;CREATE FUNCTION core.writer() RETURNS void LANGUAGE sql SECURITY DEFINER AS 'UPDATE core.records SET value=''forbidden''';REVOKE ALL ON FUNCTION core.writer() FROM PUBLIC`);
  const reader=new pg.Client({host:server.host,port:server.port,user:'core_emergency_reader',password:server.password,database:'reader_acl',ssl:false});await reader.connect();
  try{
   const check=()=>assertEmergencyReaderPrivileges(reader,{role:'core_emergency_reader',domain:'core',postgresMajor:major});await check();
   await reader.query('SET default_transaction_read_only=off');for(const sql of ["UPDATE core.records SET value='forbidden'",'CREATE TABLE core.forbidden(id INT)','SELECT * FROM people.records','SELECT core.writer()'])await assert.rejects(reader.query(sql),{code:'42501'});await reader.query('SET default_transaction_read_only=on');
   await db.query('GRANT SELECT(id) ON core.records TO core_emergency_reader WITH GRANT OPTION');await assert.rejects(check(),/EMERGENCY_READER_/);await db.query('REVOKE SELECT(id) ON core.records FROM core_emergency_reader');await check();
   await db.query('GRANT USAGE ON SCHEMA core TO core_emergency_reader WITH GRANT OPTION');await assert.rejects(check(),/EMERGENCY_READER_/);await db.query('REVOKE GRANT OPTION FOR USAGE ON SCHEMA core FROM core_emergency_reader');await check();
   assert.equal((await db.query('SELECT value FROM core.records')).rows[0].value,'saved');
  }finally{await reader.end();}
 }finally{await server.close();}
});
