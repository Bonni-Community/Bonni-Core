import pg from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import { readAppSchemaUpgrade } from '../apps/app-schema-contract.mjs';

const VERSION='bonni.restore-app-participants/v1', KIND='stueberl-open-tabs/v1';
// Firstparty owner contract: the finite schema/owner/runtime relationships from
// core/database/data-domains. The host cannot substitute live code or roles.
const CAPTURE_DOMAINS=Object.freeze(['core','people','organization','privacy','hocket','kontor','meet','stueberl','pos','hub','gourmet','capture','paypal','works','ressort']);
const CAPTURE_CONTRACT=Object.freeze({protocol:'bonni.restore-capture/v1',captureVersion:'row-image-v1',technicalSchemas:[{schema:'bonni_ops',tables:['_BonniOpsMigration']}],domains:CAPTURE_DOMAINS.map(schema=>Object.freeze({schema,owner:schema+'_owner',runtimeRole:schema+'_user'}))});
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,HASH=/^[a-f0-9]{64}$/,KEY=/^[a-z][a-z0-9_-]{0,62}$/;
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const hash=value=>createHash('sha256').update(value).digest('hex');
const equal=(a,b)=>canonical(a)===canonical(b);
const fail=code=>{throw Object.assign(new Error(code),{code,statusCode:503});};
function streamId(opId,key){const bytes=Buffer.from(hash(VERSION+':'+opId+':'+key+':stueberl.bar.open-tabs').slice(0,32),'hex');bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;const text=bytes.toString('hex');return `${text.slice(0,8)}-${text.slice(8,12)}-${text.slice(12,16)}-${text.slice(16,20)}-${text.slice(20)}`;}
async function verifiedFile(filename,sha){
  if(!path.isAbsolute(filename||'')||!HASH.test(sha||''))fail('RESTORE_APP_SQL_INVALID');
  const fd=await fs.open(filename,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await fd.stat();if(!before.isFile()||before.nlink!==1||before.size<1||before.size>1024*1024||(before.mode&0o022))fail('RESTORE_APP_SQL_FILE_UNSAFE');
    const bytes=await fd.readFile();const after=await fd.stat();if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||hash(bytes)!==sha)fail('RESTORE_APP_SQL_CHANGED');return bytes.toString('utf8');
  }finally{await fd.close();}
}
// Lex only statement boundaries. Comments, quoted identifiers/text and dollar
// bodies cannot smuggle an outer transaction command or psql meta-command.
function statements(source){
  let mask='',i=0;
  while(i<source.length){
    const rest=source.slice(i);let match;
    if(rest.startsWith('--')){const end=source.indexOf('\n',i);i=end<0?source.length:end;mask+=' ';continue;}
    if(rest.startsWith('/*')){let depth=1;i+=2;while(depth&&i<source.length){if(source.startsWith('/*',i)){depth++;i+=2;}else if(source.startsWith('*/',i)){depth--;i+=2;}else i++;}if(depth)fail('RESTORE_APP_SQL_LEXICAL_INVALID');mask+=' ';continue;}
    if(rest[0]==="'"||rest[0]==='"'){const quote=rest[0];i++;let closed=false;while(i<source.length){if(source[i]===quote){if(source[i+1]===quote){i+=2;continue;}i++;closed=true;break;}if(source[i]==='\\'&&quote==="'")fail('RESTORE_APP_SQL_ESCAPE_UNSUPPORTED');i++;}if(!closed)fail('RESTORE_APP_SQL_LEXICAL_INVALID');mask+=' _ ';continue;}
    if((match=/^\$(?:[a-zA-Z_][a-zA-Z0-9_]*)?\$/.exec(rest))){const end=source.indexOf(match[0],i+match[0].length);if(end<0)fail('RESTORE_APP_SQL_LEXICAL_INVALID');i=end+match[0].length;mask+=' _ ';continue;}
    if(rest[0]==='\\')fail('RESTORE_APP_SQL_META_COMMAND_DENIED');mask+=source[i++];
  }
  return mask.split(';').map(text=>text.trim()).filter(Boolean);
}
export function unwrapRestoreAppSql(source){
  if(typeof source!=='string')fail('RESTORE_APP_SQL_INVALID');const parts=statements(source);
  if(parts[0]?.toUpperCase()!=='BEGIN'||parts.at(-1)?.toUpperCase()!=='COMMIT')fail('RESTORE_APP_SQL_TRANSACTION_ENVELOPE_REQUIRED');
  if(parts.slice(1,-1).some(text=>/^(?:BEGIN|COMMIT|END|ROLLBACK|ABORT|SAVEPOINT|RELEASE|START|PREPARE|VACUUM|COPY)\b/i.test(text)))fail('RESTORE_APP_SQL_TRANSACTION_CONTROL_DENIED');
  const start=/^(?:\s|--[^\n]*(?:\n|$))*BEGIN\s*;/i.exec(source),end=/COMMIT\s*;\s*$/i.exec(source);
  if(!start||!end)fail('RESTORE_APP_SQL_TRANSACTION_ENVELOPE_REQUIRED');return source.slice(start[0].length,end.index);
}

// This catalog-driven installation runs AFTER pg_restore's DDL/DATA in the
// SAME psql transaction. It uses actual restored table OIDs and exact column
// signatures, matching core/database/mirror-journal's row-image contract.
function captureSql(domain){const source=`
CREATE SCHEMA IF NOT EXISTS stueberl_mirror AUTHORIZATION stueberl_owner;
REVOKE ALL ON SCHEMA stueberl_mirror FROM PUBLIC;
SET LOCAL ROLE stueberl_owner;
CREATE TABLE IF NOT EXISTS stueberl_mirror.batch(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),position bigint GENERATED ALWAYS AS IDENTITY UNIQUE,tx bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TABLE IF NOT EXISTS stueberl_mirror.change(position bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,batch_id uuid NOT NULL REFERENCES stueberl_mirror.batch(id) ON DELETE CASCADE,"tableName" text NOT NULL,"beforeRow" jsonb,"afterRow" jsonb,spec jsonb NOT NULL);
CREATE INDEX IF NOT EXISTS change_batch_id ON stueberl_mirror.change(batch_id,position);
CREATE TABLE IF NOT EXISTS stueberl_mirror.receipt(id uuid PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT clock_timestamp());
DO $empty$ BEGIN IF current_setting('bonni.mirror_apply',true)='on' THEN RAISE EXCEPTION 'RESTORE_APP_CAPTURE_SUPPRESSED'; END IF; END $empty$;
CREATE OR REPLACE FUNCTION stueberl_mirror.lock_writes() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $lock$ BEGIN PERFORM pg_advisory_xact_lock(187345931,hashtext(TG_TABLE_SCHEMA));RETURN NULL;END $lock$;
CREATE OR REPLACE FUNCTION stueberl_mirror.capture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET TimeZone='UTC' AS $capture$
DECLARE batch uuid;BEGIN IF current_setting('bonni.mirror_apply',true)='on' THEN RETURN NULL;END IF;
batch:=NULLIF(current_setting('bonni.mirror_batch_id',true),'')::uuid;IF batch IS NULL THEN batch:=gen_random_uuid();PERFORM set_config('bonni.mirror_batch_id',batch::text,true);END IF;
INSERT INTO stueberl_mirror.batch(id,tx) VALUES(batch,txid_current()) ON CONFLICT(id) DO NOTHING;
INSERT INTO stueberl_mirror.change(batch_id,"tableName","beforeRow","afterRow",spec) VALUES(batch,TG_TABLE_NAME,CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END,CASE WHEN TG_OP='DELETE' THEN NULL ELSE to_jsonb(NEW) END,TG_ARGV[0]::jsonb);RETURN NULL;END $capture$;
DO $bind$ DECLARE item record;columns_json jsonb;keys_json jsonb;specification text;BEGIN
FOR item IN SELECT c.relname,c.relkind,c.relispartition FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='stueberl' AND c.relkind IN('r','p') ORDER BY c.relname LOOP
IF item.relname IN('_prisma_migrations','_BonniRuntimeMigration','_bonni_app_schema') THEN
EXECUTE format('DROP TRIGGER IF EXISTS bonni_mirror_lock ON stueberl.%I',item.relname);EXECUTE format('DROP TRIGGER IF EXISTS zz_bonni_mirror_capture ON stueberl.%I',item.relname);CONTINUE;END IF;
IF item.relkind<>'r' OR item.relispartition THEN RAISE EXCEPTION 'DATABASE_MIRROR_PARTITION_REQUIRES_MIGRATION';END IF;
SELECT jsonb_agg(jsonb_build_object('name',a.attname,'type',tn.nspname||'.'||ty.typname||':'||a.atttypmod::text,'generated',a.attgenerated<>'','identity',a.attidentity='a','sequence',pg_get_serial_sequence(format('%I.%I',n.nspname,c.relname),a.attname)) ORDER BY a.attnum) INTO columns_json
FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_type ty ON ty.oid=a.atttypid JOIN pg_namespace tn ON tn.oid=ty.typnamespace WHERE n.nspname='stueberl' AND c.relname=item.relname AND a.attnum>0 AND NOT a.attisdropped;
SELECT jsonb_agg(a.attname::text ORDER BY k.ordinality) INTO keys_json FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(num,ordinality) JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.num
WHERE n.nspname='stueberl' AND c.relname=item.relname AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL AND k.ordinality<=i.indnkeyatts AND NOT EXISTS(SELECT 1 FROM unnest(i.indkey) WITH ORDINALITY AS nullable(num,ordinality) JOIN pg_attribute field ON field.attrelid=c.oid AND field.attnum=nullable.num WHERE nullable.ordinality<=i.indnkeyatts AND NOT field.attnotnull)
GROUP BY i.indexrelid,i.indisprimary ORDER BY i.indisprimary DESC,i.indexrelid LIMIT 1;
IF columns_json IS NULL OR keys_json IS NULL THEN RAISE EXCEPTION 'DATABASE_MIRROR_TABLE_KEY_REQUIRED';END IF;specification:=jsonb_build_object('columns',columns_json,'keys',keys_json)::text;
EXECUTE format('DROP TRIGGER IF EXISTS bonni_mirror_lock ON stueberl.%I',item.relname);EXECUTE format('DROP TRIGGER IF EXISTS zz_bonni_mirror_capture ON stueberl.%I',item.relname);
EXECUTE format('CREATE TRIGGER bonni_mirror_lock BEFORE INSERT OR UPDATE OR DELETE ON stueberl.%I FOR EACH STATEMENT EXECUTE FUNCTION stueberl_mirror.lock_writes()',item.relname);
EXECUTE format('CREATE TRIGGER zz_bonni_mirror_capture AFTER INSERT OR UPDATE OR DELETE ON stueberl.%I FOR EACH ROW EXECUTE FUNCTION stueberl_mirror.capture(%L)',item.relname,specification);
END LOOP;END $bind$;
GRANT USAGE ON SCHEMA stueberl_mirror TO stueberl_user;GRANT SELECT,DELETE ON stueberl_mirror.batch TO stueberl_user;GRANT SELECT ON stueberl_mirror.change TO stueberl_user;GRANT SELECT,INSERT ON stueberl_mirror.receipt TO stueberl_user;
REVOKE ALL ON FUNCTION stueberl_mirror.lock_writes() FROM PUBLIC;REVOKE ALL ON FUNCTION stueberl_mirror.capture() FROM PUBLIC;RESET ROLE;
`;return source.replaceAll('stueberl',domain);}

async function owningApp(entry){
  if(!path.isAbsolute(entry.appRoot||'')||path.resolve(entry.appRoot)!==await fs.realpath(entry.appRoot)
    ||entry.sqlPath!==path.join(entry.appRoot,'database/migrations/open-tabs-restore-v1.sql'))fail('RESTORE_APP_OWNING_PACKAGE_REQUIRED');
  const manifest=await verifiedFile(path.join(entry.appRoot,'manifest.ts'),entry.manifestSha256);
  function declaration(name){const matches=[...manifest.matchAll(new RegExp('\\b'+name+':\\s*(\\{[^{}]*\\})','g'))];
    if(matches.length!==1)fail('RESTORE_APP_MANIFEST_DECLARATION_REQUIRED');let row;try{row=JSON.parse(matches[0][1]);}catch{fail('RESTORE_APP_MANIFEST_DECLARATION_REQUIRED');}
    if(Object.keys(row).sort().join(',')!=='file,schema,sha256')fail('RESTORE_APP_MANIFEST_DECLARATION_REQUIRED');return row;}
  const restore=declaration('restoreGeneration'),upgrade=declaration('schemaUpgrade');
  if(restore.schema!=='bonni.app-restore-generation/v1'||restore.file!=='database/migrations/open-tabs-restore-v1.json')fail('RESTORE_APP_OWNING_PACKAGE_REQUIRED');
  const descriptor=JSON.parse(await verifiedFile(path.join(entry.appRoot,restore.file),restore.sha256));
  if(descriptor.schema!==restore.schema||descriptor.moduleKey!=='app.stueberlapp'||descriptor.domain!=='stueberl'||descriptor.scope!=='stueberl.bar.open-tabs'
    ||descriptor.ownerRole!=='stueberl_owner'||descriptor.functionName!=='complete_open_tabs_restore_v1'||descriptor.argumentTypes!=='uuid,text,uuid,bigint,uuid,bigint'
    ||descriptor.receiptTable!=='StueberlRealtimeRestoreReceipt'||descriptor.sql?.file!=='database/migrations/open-tabs-restore-v1.sql'||descriptor.sql?.sha256!==entry.sqlSha256)fail('RESTORE_APP_OWNING_PACKAGE_REQUIRED');
  const migration=await readAppSchemaUpgrade(entry.appRoot,'app.stueberlapp',{mode:'scoped-v1',domain:'stueberl',schemaUpgrade:upgrade});
  if(!migration||!migration.contract.tables.some(table=>table.name==='StueberlRealtimeRestoreReceipt'))fail('RESTORE_APP_OWNING_PACKAGE_REQUIRED');
  const source=await verifiedFile(entry.sqlPath,entry.sqlSha256);unwrapRestoreAppSql(source);
  if(!source.includes('stueberl.complete_open_tabs_restore_v1(')||!source.includes('SECURITY INVOKER'))fail('RESTORE_APP_OWNING_SQL_REQUIRED');
  return {source,descriptorSha256:restore.sha256,schemaSha256:migration.plan.contract.sha256,sourceSha256:migration.plan.source.sha256,migrationSha256:migration.sha256};
}

const CORE_AUTH_CONTRACT={protocol:'bonni.core-auth-restore/v1',sourceFiles:{
  'session.prisma':'e83f69fd60d7a20cab8faff08bc7750fba4402cee6a65b4e5f847d346a5ff23c',
  'two-factor.prisma':'c70a6de8b2a1f4358f50a47d73f1d9c166882d3701a61b8b85204b5e1bb5aedf'
},tables:{
  Session:[['id','text',true],['accountId','text',true],['tokenHash','text',false],['ipAddress','text',false],['userAgent','text',false],['terminalId','text',false],['credentialRevision','int4',true],['mfaVerifiedAt','timestamp',false],['mfaProviderId','text',false],['mfaMethod','text',false],['startedAt','timestamp',true],['endedAt','timestamp',false]],
  SecurityTwoFactorChallenge:[['id','text',true],['accountId','text',true],['purpose','SecurityTwoFactorChallengePurpose',true],['method','SecurityTwoFactorMethod',true],['credentialId','text',false],['status','SecurityTwoFactorChallengeStatus',true],['attempts','int4',true],['maxAttempts','int4',true],['providerId','text',true],['credentialRevision','int4',true],['accessScope','text',false],['moduleKey','text',false],['subjectId','text',false],['expiresAt','timestamp',true],['verifiedAt','timestamp',false],['consumedAt','timestamp',false],['ipAddress','text',false],['userAgent','text',false],['metadataJson','jsonb',false],['createdAt','timestamp',true],['updatedAt','timestamp',true]]
},enums:{SecurityTwoFactorMethod:['TOTP','RECOVERY_CODE','WEBAUTHN'],SecurityTwoFactorChallengePurpose:['LOGIN','SECURITY_SETTINGS','ADMIN_ELEVATION','DSGVO_SUBJECT_DATA_VIEW','DSGVO_SUBJECT_DATA_EXPORT','DSGVO_SUBJECT_DATA_DELETE','DSGVO_DELETION_RULE_UPDATE','MODULE_PRIVATE_DATA_ACCESS','ACCOUNT_RECOVERY_APPROVAL','ACCOUNT_RECOVERY_SUPPORT_CODE','ACCOUNT_RECOVERY_POLICY'],SecurityTwoFactorChallengeStatus:['PENDING','VERIFIED','CONSUMED','EXPIRED','FAILED','CANCELLED']}};
function coreAuthenticationSql(){
  const expected=Object.fromEntries(Object.entries(CORE_AUTH_CONTRACT.tables).map(([table,columns])=>[table,columns.map(([name,type,required])=>[name,(type.startsWith('Security')?'core.':'pg_catalog.')+type+':'+(type==='timestamp'?'3':'-1'),required]).sort((a,b)=>a[0]<b[0]?-1:1)]));
  return `SET LOCAL lock_timeout='1s';
DO $core_auth$ DECLARE item record; actual jsonb; owner_name text; BEGIN
FOR item IN SELECT key,value FROM jsonb_each('${JSON.stringify(expected)}'::jsonb) LOOP
 SELECT pg_get_userbyid(c.relowner) INTO owner_name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='core' AND c.relname=item.key AND c.relkind='r' AND NOT c.relispartition;
 IF owner_name IS DISTINCT FROM 'core_owner' OR NOT EXISTS(SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=k.conkey[1] WHERE k.conrelid=to_regclass(format('core.%I',item.key)) AND k.contype='p' AND cardinality(k.conkey)=1 AND a.attname='id') THEN RAISE EXCEPTION 'RESTORE_CORE_AUTH_OWNER_OR_SCHEMA_MISMATCH';END IF;
 SELECT jsonb_agg(jsonb_build_array(a.attname,tn.nspname||'.'||ty.typname||':'||a.atttypmod::text,a.attnotnull) ORDER BY a.attname COLLATE "C") INTO actual
 FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_type ty ON ty.oid=a.atttypid JOIN pg_namespace tn ON tn.oid=ty.typnamespace
 WHERE n.nspname='core' AND c.relname=item.key AND a.attnum>0 AND NOT a.attisdropped;
 IF actual IS DISTINCT FROM item.value THEN RAISE EXCEPTION 'RESTORE_CORE_AUTH_OWNER_OR_SCHEMA_MISMATCH';END IF;
END LOOP;
FOR item IN SELECT key,value FROM jsonb_each('${JSON.stringify(CORE_AUTH_CONTRACT.enums)}'::jsonb) LOOP
 SELECT jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) INTO actual FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='core' AND t.typname=item.key;
 IF actual IS DISTINCT FROM item.value THEN RAISE EXCEPTION 'RESTORE_CORE_AUTH_ENUM_MISMATCH';END IF;
END LOOP; END $core_auth$;
SET LOCAL ROLE core_owner;
UPDATE core."Session" SET "endedAt"=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') WHERE "endedAt" IS NULL;
UPDATE core."SecurityTwoFactorChallenge" SET status='CANCELLED',"consumedAt"=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),"updatedAt"=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') WHERE purpose='LOGIN' AND status IN('PENDING','VERIFIED') AND "consumedAt" IS NULL;
RESET ROLE;
`;
}

function securityRule(kind,schema,name,arguments_,grants=[]){return {kind,schema,name,arguments:arguments_,owner:schema.replace(/_mirror$/,'')+'_owner',grants:grants.map(([grantee,privilege])=>({grantee,privilege,grantable:false}))};}
function captureRules(schema){const mirror=schema+'_mirror',runtime=schema+'_user';return [
  securityRule('schema',mirror,mirror,'',[[runtime,'USAGE']]),
  ...['batch','change','receipt'].map(name=>securityRule('table',mirror,name,'',(name==='batch'?['SELECT','DELETE']:name==='receipt'?['SELECT','INSERT']:['SELECT']).map(privilege=>[runtime,privilege]))),
  ...['batch_position_seq','change_position_seq'].map(name=>securityRule('sequence',mirror,name,'')),
  ...['lock_writes','capture'].map(name=>securityRule('function',mirror,name,''))
];}
function maintenanceRules(){return [
  securityRule('table','stueberl','StueberlRealtimeRestoreReceipt','',[['stueberl_user','SELECT'],['stueberl_user','INSERT']]),
  securityRule('column','stueberl','StueberlRealtimeRestoreReceipt','operationId',[['stueberl_user','UPDATE']]),
  securityRule('function','stueberl','complete_open_tabs_restore_v1','p_operation_id uuid, p_plan_sha256 text, p_restored_source_stream_id uuid, p_restored_source_revision bigint, p_target_stream_id uuid, p_target_database_oid bigint'),
  securityRule('function','stueberl','reject_open_tabs_restore_receipt_change_v1','')
];}

export async function createRestoreAppParticipants({maintenanceUrl,maintenanceProfiles,stateRoot,participants=[],coreAuthorities=[],vereinLegacyAdmission,vereinLegacyAppRoot}){
  // Only the private DEV43 adapter can issue this in-process admission. A
  // manifest/profile/HTTP boolean cannot relax normal restore contracts.
  const legacy=vereinLegacyAdmission===undefined?null:(await import('../runtime/verein-dev43-domain-adapter.mjs')).assertVereinLegacyParticipantAdmission(vereinLegacyAdmission);
  const profiles=new Map();
  const inputs=maintenanceProfiles||{default:{maintenanceUrl}};
  if(!inputs||typeof inputs!=='object'||Array.isArray(inputs)||!Object.keys(inputs).length)fail('RESTORE_APP_CONFIGURATION_INVALID');
  for(const [key,value]of Object.entries(inputs)){let base;try{base=new URL(value.maintenanceUrl);}catch{fail('RESTORE_APP_MAINTENANCE_URL_INVALID');}
    if(!KEY.test(key)||!['postgres:','postgresql:'].includes(base.protocol))fail('RESTORE_APP_MAINTENANCE_URL_INVALID');profiles.set(key,base);}
  if(!path.isAbsolute(stateRoot||'')||!Array.isArray(participants)||participants.length>1)fail('RESTORE_APP_CONFIGURATION_INVALID');
  if(!Array.isArray(coreAuthorities)||coreAuthorities.length>16)fail('RESTORE_CORE_AUTHORITY_INVALID');
  for(const authority of coreAuthorities){
    if(!authority||Object.keys(authority).some(key=>!['canonicalKey','replicaKeys','journalDisposition'].includes(key))||!KEY.test(authority.canonicalKey||'')||!Array.isArray(authority.replicaKeys)||authority.replicaKeys.length>1||authority.replicaKeys.some(key=>!KEY.test(key))||new Set([authority.canonicalKey,...authority.replicaKeys]).size!==authority.replicaKeys.length+1)fail('RESTORE_CORE_AUTHORITY_INVALID');
    if(authority.journalDisposition!==(authority.replicaKeys.length?'replay-to-reserve':'retain-authoritative'))fail('RESTORE_CORE_JOURNAL_DISPOSITION_REQUIRED');
  }
  if(coreAuthorities.length)for(const [file,sha]of Object.entries(CORE_AUTH_CONTRACT.sourceFiles))await verifiedFile(fileURLToPath(new URL('../../prisma/domains/system/identity/'+file,import.meta.url)),sha);
  const authorities=coreAuthorities.map(authority=>Object.freeze({...authority,replicaKeys:Object.freeze([...authority.replicaKeys])}));
  const configured=[];
  for(const entry of participants){
    if(!entry||Object.keys(entry).some(key=>!['kind','canonicalKey','replicaKeys','appRoot','manifestSha256','sqlPath','sqlSha256','journalDisposition'].includes(key))||entry.kind!==KIND||!KEY.test(entry.canonicalKey||'')
      ||!Array.isArray(entry.replicaKeys)||entry.replicaKeys.length>1||entry.replicaKeys.some(key=>!KEY.test(key))||new Set([entry.canonicalKey,...entry.replicaKeys]).size!==entry.replicaKeys.length+1)fail('RESTORE_APP_PARTICIPANT_INVALID');
    if(!entry.replicaKeys.length&&entry.journalDisposition!=='retain-authoritative'||entry.replicaKeys.length&&entry.journalDisposition!==undefined&&entry.journalDisposition!=='replay-to-reserve')fail('RESTORE_APP_JOURNAL_DISPOSITION_REQUIRED');
    const binding=await owningApp(entry);
    configured.push(Object.freeze({...entry,journalDisposition:entry.replicaKeys.length?'replay-to-reserve':'retain-authoritative',descriptorSha256:binding.descriptorSha256,schemaSha256:binding.schemaSha256,sourceSha256:binding.sourceSha256,migrationSha256:binding.migrationSha256,replicaKeys:Object.freeze([...entry.replicaKeys])}));
  }
  await fs.mkdir(stateRoot,{recursive:true,mode:0o700});
  const root=await fs.realpath(stateRoot),rootStat=await fs.lstat(stateRoot);
  if(root!==path.resolve(stateRoot)||!rootStat.isDirectory()||rootStat.isSymbolicLink()||(rootStat.mode&0o077))fail('RESTORE_APP_STATE_UNSAFE');
  const shadowOids=new Map();
  function prepareCorePlan(targets){
    if(!Array.isArray(targets))fail('RESTORE_CORE_AUTHORITY_INVALID');
    const relevant=targets.filter(target=>target.domains.includes('core')).map(target=>target.key);
    const declared=authorities.flatMap(authority=>[authority.canonicalKey,...authority.replicaKeys]);
    if(new Set(declared).size!==declared.length||!equal([...relevant].sort(),[...declared].sort()))fail('RESTORE_CORE_AUTHORITY_REQUIRED');
    return authorities.map(authority=>{
      const position=targets.findIndex(target=>target.key===authority.canonicalKey);if(authority.replicaKeys.some(key=>targets.findIndex(target=>target.key===key)<position))fail('RESTORE_CORE_CANONICAL_STAGE_REQUIRED');
      return {protocol:CORE_AUTH_CONTRACT.protocol,canonicalKey:authority.canonicalKey,replicaKeys:[...authority.replicaKeys],journalDisposition:authority.journalDisposition,contractSha256:hash(canonical(CORE_AUTH_CONTRACT))};
    });
  }
  function prepareCapturePlan(targets){
    legacy?.assertTargets(targets);
    if(!Array.isArray(targets)||!targets.length)fail('RESTORE_CAPTURE_PLAN_INVALID');
    return targets.map(target=>{
      if(!profiles.has(target.clusterKey||'default')||!KEY.test(target.key||'')||!Array.isArray(target.domains)||!target.domains.length||new Set(target.domains).size!==target.domains.length||!Array.isArray(target.security))fail('RESTORE_CAPTURE_PLAN_INVALID');
      const domains=target.domains.map(schema=>{
        const contract=CAPTURE_CONTRACT.domains.find(value=>value.schema===schema);
        if(!contract)fail('RESTORE_CAPTURE_CONTRACT_REQUIRED');
        const owning=target.security.find(value=>value.kind==='schema'&&value.schema===schema);
        if(!owning||owning.owner!==contract.owner)fail('RESTORE_CAPTURE_OWNER_MISMATCH');
        if(target.security.some(value=>(value.schema===schema||value.schema===schema+'_mirror')&&!['_prisma_migrations','_BonniRuntimeMigration','_bonni_app_schema'].includes(value.name)&&value.owner!==contract.owner))fail('RESTORE_CAPTURE_OWNER_MISMATCH');
        return {...contract};
      });
      const allowed=new Set(['public','_bonni_restore','bonni_ops',...target.domains.flatMap(schema=>[schema,schema+'_mirror'])]);
      if(target.security.some(value=>value.schema==='bonni_ops'&&!(value.kind==='schema'||value.kind==='table'&&value.name==='_BonniOpsMigration')))fail('RESTORE_CAPTURE_UNDECLARED_SCHEMA');
      if(target.security.some(value=>!allowed.has(value.schema)&&value.kind!=='default'
        ||value.schema==='public'&&['table','sequence','column'].includes(value.kind)&&!legacy?.allowsPublicSecurityObject(target,value)))fail('RESTORE_CAPTURE_UNDECLARED_SCHEMA');
      return {key:target.key,clusterKey:target.clusterKey||'default',domains,contractSha256:hash(canonical(CAPTURE_CONTRACT))};
    });
  }
  function preparePlan(opId,targets){
    if(!UUID.test(opId||'')||!Array.isArray(targets)||targets.some(target=>!KEY.test(target.key||'')||!Array.isArray(target.domains)))fail('RESTORE_APP_PLAN_INVALID');
    legacy?.assertTargets(targets);
    const relevant=targets.filter(target=>target.domains.includes('stueberl')&&!legacy?.allowsAbsentAppTarget(target)).map(target=>target.key);
    const declared=configured.flatMap(entry=>[entry.canonicalKey,...entry.replicaKeys]);
    if(!equal([...relevant].sort(),[...declared].sort()))fail('RESTORE_APP_COHORT_BINDING_REQUIRED');
    return configured.map(entry=>{
      const position=targets.findIndex(target=>target.key===entry.canonicalKey);
      if(entry.replicaKeys.some(key=>targets.findIndex(target=>target.key===key)<position))fail('RESTORE_APP_CANONICAL_STAGE_REQUIRED');
      return Object.freeze({kind:KIND,moduleKey:'app.stueberlapp',scope:'stueberl.bar.open-tabs',canonicalKey:entry.canonicalKey,
        replicaKeys:[...entry.replicaKeys],journalDisposition:entry.journalDisposition,sqlSha256:entry.sqlSha256,manifestSha256:entry.manifestSha256,descriptorSha256:entry.descriptorSha256,schemaSha256:entry.schemaSha256,sourceSha256:entry.sourceSha256,migrationSha256:entry.migrationSha256,targetStreamId:streamId(opId,entry.canonicalKey)});
    });
  }
  function checkedPlan(plan){
    if(!HASH.test(plan?.planHash||'')||!equal(plan.appParticipants,preparePlan(plan.opId,plan.targets))||!equal(plan.captureParticipants,prepareCapturePlan(plan.targets))||!equal(plan.coreParticipants,prepareCorePlan(plan.targets)))fail('RESTORE_APP_PLAN_BINDING_MISMATCH');
    for(const restored of plan.restoreRoots||[]){const relative=path.relative(path.resolve(restored),root),reverse=path.relative(root,path.resolve(restored));
      if(relative===''||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)
        ||reverse===''||!reverse.startsWith('..'+path.sep)&&reverse!=='..'&&!path.isAbsolute(reverse))fail('RESTORE_APP_STATE_OVERLAP');}
  }
  async function script(plan,key,name,source,variables,extraObjects){
    const sha256=hash(source),file=path.join(root,`${plan.planHash}-${key}-${name}.sql`);
    try{await verifiedFile(file,sha256);}
    catch(error){
      if(error.code!=='ENOENT')throw error;
      const temporary=path.join(root,'.pending-'+randomUUID()+'.sql');
      try{const fd=await fs.open(temporary,'wx',0o600);try{await fd.writeFile(source);await fd.sync();}finally{await fd.close();}
        // The serialized host/driver lease owns this private directory. Only a
        // complete durable script becomes visible under its deterministic name.
        try{await verifiedFile(file,sha256);await fs.unlink(temporary);}catch(existing){if(existing.code!=='ENOENT')throw existing;await fs.rename(temporary,file);}
        const directory=await fs.open(root,constants.O_RDONLY|constants.O_DIRECTORY);try{await directory.sync();}finally{await directory.close();}
      }finally{await fs.unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
    }
    return {path:file,sha256,...(variables?{variables}:{} ),...(extraObjects?{extraObjects}:{})};
  }
  async function beforeReceipt({plan,target,shadowOid}){
    checkedPlan(plan);if(!plan.targets.some(value=>equal(value,target))||!Number.isSafeInteger(shadowOid)||shadowOid<1)fail('RESTORE_APP_SHADOW_BINDING_INVALID');
    const captures=plan.captureParticipants.find(value=>value.key===target.key);
    const scripts=[];
    const entry=configured.find(value=>[value.canonicalKey,...value.replicaKeys].includes(target.key));
    if(entry){const binding=await owningApp(entry);if(!equal([binding.descriptorSha256,binding.schemaSha256,binding.sourceSha256,binding.migrationSha256],[entry.descriptorSha256,entry.schemaSha256,entry.sourceSha256,entry.migrationSha256]))fail('RESTORE_APP_OWNING_PACKAGE_CHANGED');const body=unwrapRestoreAppSql(binding.source);scripts.push(await script(plan,target.key,'maintenance',body,undefined,maintenanceRules()));}
    for(const contract of captures.domains)scripts.push(await script(plan,target.key,'capture-'+contract.schema,captureSql(contract.schema),undefined,captureRules(contract.schema)));
    if(plan.coreParticipants.some(participant=>participant.canonicalKey===target.key))scripts.push(await script(plan,target.key,'core-authentication',coreAuthenticationSql()));
    if(!entry)return scripts;
    const own=plan.appParticipants.find(value=>value.canonicalKey===entry.canonicalKey);
    const identity=plan.planHash+':'+entry.canonicalKey;
    if(target.key===entry.canonicalKey){const prior=shadowOids.get(identity);if(prior&&prior!==shadowOid)fail('RESTORE_APP_SHADOW_BINDING_CHANGED');shadowOids.set(identity,shadowOid);}
    const canonicalOid=shadowOids.get(identity);if(!canonicalOid)fail('RESTORE_APP_CANONICAL_STAGE_REQUIRED');
    if(target.key===entry.canonicalKey){
      const rotation=`SET LOCAL lock_timeout='1s';\nDO $state$ BEGIN IF (SELECT count(*) FROM stueberl."StueberlRealtimeState" WHERE scope='stueberl.bar.open-tabs')<>1 THEN RAISE EXCEPTION 'RESTORE_APP_SOURCE_STATE_REQUIRED';END IF;END $state$;\nSET LOCAL ROLE stueberl_owner;\nSELECT * FROM stueberl.complete_open_tabs_restore_v1(:'restore_operation_id'::uuid,:'restore_plan_sha',\n(SELECT "streamId" FROM stueberl."StueberlRealtimeState" WHERE scope='stueberl.bar.open-tabs'),\n(SELECT revision FROM stueberl."StueberlRealtimeState" WHERE scope='stueberl.bar.open-tabs'),:'app_target_stream_id'::uuid,:'app_canonical_shadow_oid'::bigint);\nRESET ROLE;\n`;
      scripts.push(await script(plan,target.key,'rotation',rotation,{app_target_stream_id:own.targetStreamId,app_canonical_shadow_oid:String(canonicalOid)}));
    }
    return scripts;
  }
  const urlFor=(database,target)=>{const base=profiles.get(target?.clusterKey||'default');if(!base)fail('RESTORE_APP_CLUSTER_BINDING_REQUIRED');const url=new URL(base);url.pathname='/'+encodeURIComponent(database);url.searchParams.delete('schema');return url.toString();};
  async function connection(database,target){const client=new pg.Client({connectionString:urlFor(database,target),connectionTimeoutMillis:3000,statement_timeout:10000,application_name:'bonni-restore-app-participants'});await client.connect();return client;}
  async function locate(plan,staged){
    const records=new Map();let published;
    for(const target of plan.targets){const base=profiles.get(target.clusterKey||'default');if(!base)fail('RESTORE_APP_CLUSTER_BINDING_REQUIRED');
      const client=await connection(decodeURIComponent(base.pathname.slice(1)),target);try{
        const cluster=String((await client.query('SELECT system_identifier::text FROM pg_control_system()')).rows[0].system_identifier);
        const stage=staged.find(value=>value.key===target.key);
        if(!stage||!Number.isSafeInteger(stage.shadowOid)||stage.originalOid!==target.originalOid||target.clusterId!==cluster)fail('RESTORE_APP_STAGED_TARGET_INVALID');
        const row=(await client.query('SELECT oid::int,datname,datallowconn FROM pg_database WHERE oid=$1::oid',[stage.shadowOid])).rows[0];
        const live=row?.datname===target.database;if(!row||!row.datallowconn||(!live&&row.datname!==stage.shadowDatabase))fail('RESTORE_APP_SHADOW_BINDING_CHANGED');
        if(published!==undefined&&published!==live)fail('RESTORE_APP_PUBLICATION_MIXED');published=live;records.set(target.key,{...row,stage,target});
        if(!live){const original=(await client.query('SELECT datallowconn FROM pg_database WHERE oid=$1::oid',[target.originalOid])).rows[0];if(!original||original.datallowconn)fail('RESTORE_APP_ORIGINAL_NOT_FENCED');}
      }finally{await client.end();}
    }return {records,published:Boolean(published)};
  }
  async function scopeReceipt(database,plan,scope,canonicalOid,target){
    const client=await connection(database,target);try{
      const row=(await client.query(`SELECT "operationId"::text,"planSha256",scope,"targetDatabaseOid"::text,"sourceStreamId"::text,"sourceRevision"::text,"targetStreamId"::text,"targetRevision"::text,to_char("completedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "completedAt" FROM stueberl."StueberlRealtimeRestoreReceipt" WHERE "operationId"=$1`,[plan.opId])).rows[0];
      const state=(await client.query('SELECT "streamId"::text,revision::text FROM stueberl."StueberlRealtimeState" WHERE scope=$1',[scope.scope])).rows[0];
      if(!row||row.planSha256!==plan.planHash||row.scope!==scope.scope||row.targetDatabaseOid!==String(canonicalOid)||row.targetStreamId!==scope.targetStreamId||row.targetRevision!=='0'
        ||!UUID.test(row.sourceStreamId)||!/^(0|[1-9][0-9]*)$/.test(row.sourceRevision)||!state||state.streamId!==scope.targetStreamId||BigInt(state.revision)<0n)fail('RESTORE_APP_SCOPE_RECEIPT_MISMATCH');
      return {row,state};
    }finally{await client.end();}
  }
  async function checkCohorts(plan,staged,execute){
    checkedPlan(plan);
    const {records,published}=await locate(plan,staged),scopes=[];
    const mirror=await import('../../dist/core/database/mirror-journal.js');
    for(const target of plan.captureParticipants){const actual=records.get(target.key);if(!actual)fail('RESTORE_CAPTURE_TARGET_REQUIRED');
      const client=await connection(actual.datname,actual.target);try{for(const contract of target.domains)await mirror.assertMirrorJournalSignatures(client,contract.schema);}finally{await client.end();}}

    const core=[];
    for(const scope of plan.coreParticipants){
      const source=records.get(scope.canonicalKey);if(!source)fail('RESTORE_CORE_AUTHORITY_REQUIRED');
      const sourcePool=new pg.Pool({connectionString:urlFor(source.datname,source.target),max:2,connectionTimeoutMillis:3000,statement_timeout:10000});const replicas=[];
      try{
        async function closed(pool){const state=(await pool.query(`SELECT NOT EXISTS(SELECT 1 FROM core."Session" WHERE "endedAt" IS NULL) AND NOT EXISTS(SELECT 1 FROM core."SecurityTwoFactorChallenge" WHERE purpose='LOGIN' AND status IN('PENDING','VERIFIED') AND "consumedAt" IS NULL) AS closed`)).rows[0];if(!state?.closed)fail('RESTORE_CORE_AUTH_NOT_CLOSED');}
        if(!published){
          await closed(sourcePool);
          const invalid=await sourcePool.query(`WITH actual AS (
            SELECT c.relname,convert_from(substring(t.tgargs FROM 1 FOR octet_length(t.tgargs)-1),'UTF8')::jsonb AS spec
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_trigger t ON t.tgrelid=c.oid
            WHERE n.nspname='core' AND t.tgname='zz_bonni_mirror_capture' AND NOT t.tgisinternal)
            SELECT EXISTS(SELECT 1 FROM core_mirror.change c LEFT JOIN actual a ON a.relname=c."tableName" WHERE a.spec IS NULL OR c.spec IS DISTINCT FROM a.spec) AS invalid`);
          if(invalid.rows[0].invalid)fail('RESTORE_CORE_HISTORICAL_MIRROR_SPEC_MISMATCH');
        }
        for(const key of scope.replicaKeys){const replica=records.get(key);if(!replica)fail('RESTORE_CORE_AUTHORITY_REQUIRED');const pool=new pg.Pool({connectionString:urlFor(replica.datname,replica.target),max:2,connectionTimeoutMillis:3000,statement_timeout:10000});replicas.push(pool);
          if(!published&&execute){
            if((await pool.query('SELECT count(*)::int AS count FROM core_mirror.batch')).rows[0].count)fail('RESTORE_CORE_REPLICA_WRITER_DETECTED');
            let result;for(let page=0;page<1000;page++){result=await mirror.drainMirrorJournal(sourcePool,pool,'core',100);if(result.error)throw Object.assign(new Error('RESTORE_CORE_MIRROR_REPLAY_FAILED'),{code:'RESTORE_CORE_MIRROR_REPLAY_FAILED',statusCode:503,mirrorCode:result.error,databaseCode:/^[A-Z0-9_]{1,80}$/.test(result.databaseCode||'')?result.databaseCode:undefined});if(result.pending===0)break;if(result.applied===0)fail('RESTORE_CORE_MIRROR_REPLAY_BUSY');}if(result?.pending!==0)fail('RESTORE_CORE_MIRROR_REPLAY_INCOMPLETE');
          }if(!published)await closed(pool);
        }
        core.push({...scope,canonicalTargetDatabaseOid:source.oid,sessionsInvalidated:true,loginChallengesClosed:true});
      }finally{await Promise.allSettled([sourcePool.end(),...replicas.map(pool=>pool.end())]);}
    }
    for(const scope of plan.appParticipants){
      const primary=records.get(scope.canonicalKey);if(!primary)fail('RESTORE_APP_COHORT_BINDING_REQUIRED');
      const source=await scopeReceipt(primary.datname,plan,scope,primary.oid,primary.target);
      if(!published&&source.state.revision!=='0')fail('RESTORE_APP_UNEXPECTED_WRITER');
      const primaryPool=new pg.Pool({connectionString:urlFor(primary.datname,primary.target),max:2,connectionTimeoutMillis:3000,statement_timeout:10000});
      const replicaPools=[];
      try{
        await mirror.assertMirrorJournalSignatures(primaryPool,'stueberl');
        if(!published){
          // Validate historical V1 signatures even if the destination already
          // committed their ACK. Keep business row images inside PostgreSQL.
          const invalid=await primaryPool.query(`WITH actual AS (
            SELECT c.relname,convert_from(substring(t.tgargs FROM 1 FOR octet_length(t.tgargs)-1),'UTF8')::jsonb AS spec
            FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_trigger t ON t.tgrelid=c.oid
            WHERE n.nspname='stueberl' AND t.tgname='zz_bonni_mirror_capture' AND NOT t.tgisinternal)
            SELECT EXISTS(SELECT 1 FROM stueberl_mirror.change c LEFT JOIN actual a ON a.relname=c."tableName"
              WHERE a.spec IS NULL OR c.spec IS DISTINCT FROM a.spec) AS invalid`);
          if(invalid.rows[0].invalid)fail('RESTORE_APP_HISTORICAL_MIRROR_SPEC_MISMATCH');
          const last=(await primaryPool.query('SELECT id::text FROM stueberl_mirror.batch ORDER BY position DESC LIMIT 1')).rows[0];
          if(last){
            const rotations=await primaryPool.query(`SELECT batch_id::text FROM stueberl_mirror.change WHERE "tableName"='StueberlRealtimeRestoreReceipt'
              AND "beforeRow" IS NULL AND "afterRow"->>'scope'=$1 AND "afterRow"->>'operationId'=$2
              AND "afterRow"->>'planSha256'=$3 AND "afterRow"->>'targetStreamId'=$4 AND "afterRow"->>'targetDatabaseOid'=$5 LIMIT 2`,
              [scope.scope,plan.opId.toLowerCase(),plan.planHash,scope.targetStreamId,String(primary.oid)]);
            if(rotations.rows.length!==1||rotations.rows[0].batch_id!==last.id)fail('RESTORE_APP_UNEXPECTED_MIRROR_BATCH');
            const tail=await primaryPool.query(`SELECT "tableName","beforeRow" IS NULL AS inserted,
              "beforeRow"->>'streamId' AS source_stream,"beforeRow"->>'revision' AS source_revision,
              "afterRow"->>'scope' AS scope,"afterRow"->>'streamId' AS stream,"afterRow"->>'revision' AS revision
              FROM stueberl_mirror.change WHERE batch_id=$1 ORDER BY position LIMIT 3`,[last.id]);
            const state=tail.rows.filter(row=>row.tableName==='StueberlRealtimeState'&&row.scope===scope.scope&&row.stream===scope.targetStreamId&&row.revision==='0'&&row.source_stream===source.row.sourceStreamId&&row.source_revision===source.row.sourceRevision);
            if(tail.rows.length!==2||state.length!==1)fail('RESTORE_APP_UNEXPECTED_MIRROR_BATCH');
          }else if(scope.journalDisposition==='retain-authoritative')fail('RESTORE_APP_RETAINED_JOURNAL_MISSING');
        }
        for(const key of scope.replicaKeys){
          const replica=records.get(key);if(!replica)fail('RESTORE_APP_COHORT_BINDING_REQUIRED');
          const pool=new pg.Pool({connectionString:urlFor(replica.datname,replica.target),max:2,connectionTimeoutMillis:3000,statement_timeout:10000});replicaPools.push(pool);
          await mirror.assertMirrorJournalSignatures(pool,'stueberl');
          if(!published&&execute){
            const independent=await pool.query('SELECT count(*)::int AS count FROM stueberl_mirror.batch');if(independent.rows[0].count)fail('RESTORE_APP_REPLICA_WRITER_DETECTED');
            let result;for(let page=0;page<1000;page++){
              result=await mirror.drainMirrorJournal(primaryPool,pool,'stueberl',100);
              if(result.error)throw Object.assign(new Error('RESTORE_APP_MIRROR_REPLAY_FAILED'),{code:'RESTORE_APP_MIRROR_REPLAY_FAILED',statusCode:503,mirrorCode:result.error,databaseCode:/^[A-Z0-9_]{1,80}$/.test(result.databaseCode||'')?result.databaseCode:undefined});
              if(result.pending===0)break;if(result.applied===0)fail('RESTORE_APP_MIRROR_REPLAY_BUSY');
            }if(result?.pending!==0)fail('RESTORE_APP_MIRROR_REPLAY_INCOMPLETE');
          }
          const copied=await scopeReceipt(replica.datname,plan,scope,primary.oid,replica.target);
          if(!equal(copied.row,source.row)||!published&&copied.state.revision!=='0')fail('RESTORE_APP_REPLICA_RECEIPT_MISMATCH');
        }
      }finally{await Promise.allSettled([primaryPool.end(),...replicaPools.map(pool=>pool.end())]);}
      scopes.push({kind:scope.kind,moduleKey:scope.moduleKey,scope:scope.scope,canonicalKey:scope.canonicalKey,
        replicaKeys:[...scope.replicaKeys],journalDisposition:scope.journalDisposition,targetStreamId:scope.targetStreamId,canonicalTargetDatabaseOid:primary.oid,receipt:source.row});
    }
    const legacyAbsences=[];
    if(legacy){
      const {observeVereinLegacyNativeAbsence}=await import('../runtime/verein-dev43-domain-adapter.mjs');
      for(const target of plan.targets){const actual=records.get(target.key),client=await connection(actual.datname,target);
        try{legacyAbsences.push(await observeVereinLegacyNativeAbsence({admission:vereinLegacyAdmission,client,plan,target,stage:actual.stage,appRoot:vereinLegacyAppRoot}));}
        finally{await client.end();}
      }
    }
    return {verified:true,planHash:plan.planHash,protocol:VERSION,core,scopes,...(legacy?{legacyAbsences}:{})};
  }
  return {preparePlan,prepareCapturePlan,prepareCorePlan,beforeReceipt,
    completeCohorts:(plan,staged)=>checkCohorts(plan,staged,true),
    verifyCohorts:(plan,staged)=>checkCohorts(plan,staged,false)};
}
