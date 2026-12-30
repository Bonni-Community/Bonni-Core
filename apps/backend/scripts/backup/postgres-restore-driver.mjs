import pg from 'pg';
import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const VERSION = 'bonni.postgres-restore/v1';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const KEY = /^[a-z][a-z0-9_-]{0,62}$/;
const q = value => '"' + String(value).replaceAll('"', '""') + '"';
const literal = value => "'" + String(value).replaceAll("'", "''") + "'";
function fail(code) { throw Object.assign(new Error(code), { code }); }
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex');
const equal = (left, right) => canonical(left) === canonical(right);
function identifier(value) {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 63 || /[\0\r\n]/.test(value)) fail('RESTORE_DATABASE_IDENTIFIER_INVALID');
  return value;
}
function connection(value) {
  let url;
  try { url = new URL(value); } catch { fail('RESTORE_MAINTENANCE_URL_INVALID'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || !url.password || url.hash) fail('RESTORE_MAINTENANCE_URL_INVALID');
  for (const [key] of url.searchParams) if (!['schema', 'sslmode'].includes(key) || url.searchParams.getAll(key).length !== 1) fail('RESTORE_MAINTENANCE_URL_INVALID');
  if (url.searchParams.has('sslmode') && !['disable', 'prefer', 'require', 'verify-ca', 'verify-full'].includes(url.searchParams.get('sslmode'))) fail('RESTORE_MAINTENANCE_URL_INVALID');
  const database = identifier(decodeURIComponent(url.pathname.slice(1)));
  if (['template0', 'template1'].includes(database)) fail('RESTORE_MAINTENANCE_DATABASE_INVALID');
  return { url, database, user: decodeURIComponent(url.username), host: url.hostname.replace(/^\[|\]$/g,''), port: url.port || '5432' };
}
function targetInput(target, maintenance, backup = false) {
  if (!target || !KEY.test(target.key) || (!backup && (!HASH.test(target.dumpSha256) || !path.isAbsolute(target.dumpPath)))
    || !Array.isArray(target.domains) || !target.domains.length || target.domains.some(domain => !/^[a-z][a-z0-9_]{0,40}$/.test(domain))) fail('RESTORE_TARGET_INVALID');
  identifier(target.database);
  if (['template0', 'template1', maintenance.database].includes(target.database)) fail('RESTORE_TARGET_IS_MAINTENANCE_DATABASE');
}
function validatePlan(plan, maintenance, backup = false) {
  if (!plan || !UUID.test(plan.opId) || !HASH.test(plan.planHash) || !HASH.test(plan.manifestHash)
    || !Array.isArray(plan.targets) || !plan.targets.length || plan.targets.length > 64) fail('RESTORE_PLAN_INVALID');
  const keys = new Set(), names = new Set();
  for (const target of plan.targets) {
    targetInput(target, maintenance, backup);
    if (keys.has(target.key) || names.has(target.database) || !Number.isInteger(target.originalOid) || target.originalOid < 1
      || !/^\d+$/.test(target.clusterId) || !Array.isArray(target.acl) || !Array.isArray(target.security)
      || !Array.isArray(target.settings)||target.securityHash !== hash(target.security)) fail('RESTORE_BOUND_TARGET_INVALID');
    if(target.captureSecurity!==undefined&&(!Array.isArray(target.captureSecurity)||target.captureSecurityHash!==hash(target.captureSecurity)))fail('RESTORE_CAPTURE_SECURITY_BINDING_INVALID');
    if(target.captureDatabaseCatalog!==undefined){const capture=target.captureDatabaseCatalog;if(!capture||Object.keys(capture).some(key=>!['owner','ownerOid','acl','connectionLimit','settings'].includes(key))||!Number.isSafeInteger(capture.ownerOid)||!Number.isInteger(capture.connectionLimit)||capture.connectionLimit< -1||!Array.isArray(capture.acl)||!Array.isArray(capture.settings)||target.captureDatabaseCatalogHash!==hash(capture))fail('RESTORE_CAPTURE_DATABASE_CATALOG_BINDING_INVALID');}
    keys.add(target.key); names.add(target.database);
  }
}
function names(plan, target) {
  const suffix = hash(plan.opId + ':' + target.key).slice(0, 32);
  return { shadowDatabase: 'bonni_restore_' + suffix, quarantineDatabase: 'bonni_old_' + suffix };
}
function targetUuid(plan, target) {
  const bytes = Buffer.from(hash(plan.opId + ':' + target.key).slice(0, 32), 'hex');
  bytes[6] = (bytes[6] & 15) | 80; bytes[8] = (bytes[8] & 63) | 128;
  const text = bytes.toString('hex'); return `${text.slice(0,8)}-${text.slice(8,12)}-${text.slice(12,16)}-${text.slice(16,20)}-${text.slice(20)}`;
}
async function fileHash(filename) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(filename)) digest.update(chunk);
  return digest.digest('hex');
}
async function snapshotFile(filename, expectedHash, destination, maximum = Infinity) {
  const handle = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > maximum) fail('RESTORE_INPUT_FILE_UNSAFE');
    await pipeline(handle.createReadStream({ autoClose: false }), createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
    if (await fileHash(destination) !== expectedHash) fail('RESTORE_INPUT_HASH_MISMATCH');
  } finally { await handle.close(); }
}
async function runTool(command, args, environment, capture = false) {
  if (!path.isAbsolute(command)) fail('RESTORE_TOOL_PATH_INVALID');
  const stat = await fs.lstat(command);
  if (!stat.isFile() || stat.isSymbolicLink()) fail('RESTORE_TOOL_PATH_INVALID');
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: environment, stdio: ['ignore', capture ? 'pipe' : 'ignore', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout?.on('data', chunk => { if (output.length < 1024 * 1024) output += String(chunk); });
    // Dump SQL and error text can contain private payloads. Do not log or
    // expose either through the coordinator's public diagnostic contract.
    child.stderr.on('data', () => {});
    let killDeadline;
    const timeout = setTimeout(() => {child.kill('SIGTERM');killDeadline=setTimeout(()=>child.kill('SIGKILL'),5000);}, 60 * 60_000);
    child.once('error', () => { clearTimeout(timeout);clearTimeout(killDeadline); reject(Object.assign(new Error('RESTORE_TOOL_START_FAILED'), { code: 'RESTORE_TOOL_START_FAILED' })); });
    child.once('close', code => { clearTimeout(timeout);clearTimeout(killDeadline); code === 0 ? resolve(output) : reject(Object.assign(new Error('RESTORE_TOOL_FAILED'), { code: 'RESTORE_TOOL_FAILED', exitCode: code })); });
  });
}
const aclSql = (column, kind, owner) => `COALESCE((SELECT jsonb_agg(jsonb_build_object('granteeOid',a.grantee,'grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'privilege',a.privilege_type,'grantable',a.is_grantable) ORDER BY a.grantee,a.privilege_type,a.is_grantable)
  FROM aclexplode(COALESCE(${column},acldefault('${kind}',${owner}))) a),'[]'::jsonb)`;
async function databaseRecord(client, name) {
  const result = await client.query(`SELECT oid::int,datname AS database,datdba::int AS "ownerOid",pg_get_userbyid(datdba) AS owner,
    datallowconn AS "allowConnections",datconnlimit AS "connectionLimit",pg_encoding_to_char(encoding) AS encoding,datcollate AS collate,datctype AS ctype,
    datlocprovider AS provider,shobj_description(oid,'pg_database') AS marker,${aclSql('datacl','d','datdba')} AS acl
    ,COALESCE((SELECT jsonb_agg(jsonb_build_object('roleOid',s.setrole::int,'role',CASE WHEN s.setrole=0 THEN '' ELSE pg_get_userbyid(s.setrole) END,'values',s.setconfig) ORDER BY s.setrole)
      FROM pg_db_role_setting s WHERE s.setdatabase=pg_database.oid),'[]'::jsonb) AS settings
    FROM pg_database WHERE datname=$1`, [name]);
  return result.rows[0] || null;
}
async function objectSecurity(client) {
  const result = await client.query(`
    SELECT 'schema' AS kind,n.nspname AS schema,n.nspname AS name,'' AS arguments,pg_get_userbyid(n.nspowner) AS owner,${aclSql('n.nspacl','n','n.nspowner')} AS acl FROM pg_namespace n WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema'
    UNION ALL SELECT 'table',n.nspname,c.relname,'',pg_get_userbyid(c.relowner),${aclSql('c.relacl','r','c.relowner')} FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND c.relkind IN('r','p','v','m')
    UNION ALL SELECT 'sequence',n.nspname,c.relname,'',pg_get_userbyid(c.relowner),${aclSql('c.relacl','S','c.relowner')} FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND c.relkind='S'
    UNION ALL SELECT 'column',n.nspname,c.relname,a.attname,pg_get_userbyid(c.relowner),${aclSql('a.attacl','r','c.relowner')} FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND a.attnum>0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
    UNION ALL SELECT 'default',COALESCE(n.nspname,'*'),d.defaclobjtype::text,'',pg_get_userbyid(d.defaclrole),${aclSql('d.defaclacl','r','d.defaclrole')} FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
    UNION ALL SELECT 'function',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid),pg_get_userbyid(p.proowner),${aclSql('p.proacl','f','p.proowner')} FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND p.prokind IN('f','w')
    UNION ALL SELECT 'type',n.nspname,t.typname,'',pg_get_userbyid(t.typowner),${aclSql('t.typacl','T','t.typowner')} FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND t.typtype IN('e','d')
    ORDER BY kind,schema,name,arguments`);
  return result.rows.filter(row => row.schema !== '_bonni_restore');
}

const PRIVILEGES = new Set(['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN','USAGE','CREATE','EXECUTE','CONNECT','TEMPORARY']);
function grants(acl, on) {
  return acl.map(item => {
    if (!PRIVILEGES.has(item.privilege) || typeof item.grantee !== 'string') fail('RESTORE_ACL_INVALID');
    return `GRANT ${item.privilege} ${on} TO ${item.grantee === 'PUBLIC' ? 'PUBLIC' : q(item.grantee)}${item.grantable ? ' WITH GRANT OPTION' : ''};`;
  }).join('\n');
}
function existingObjectSql(item){
  if(item.kind==='schema')return `SELECT 1 FROM pg_namespace WHERE nspname=${literal(item.schema)}`;
  if(item.kind==='function')return `SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=${literal(item.schema)} AND p.proname=${literal(item.name)} AND pg_get_function_identity_arguments(p.oid)=${literal(item.arguments)}`;
  if(item.kind==='type')return `SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname=${literal(item.schema)} AND t.typname=${literal(item.name)}`;
  return `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace ${item.kind==='column'?'JOIN pg_attribute a ON a.attrelid=c.oid':''} WHERE n.nspname=${literal(item.schema)} AND c.relname=${literal(item.name)}${item.kind==='column'?` AND a.attname=${literal(item.arguments)} AND a.attnum>0 AND NOT a.attisdropped`:''}`;
}
function rebindSecuritySql(security,optionalRules=[]) {
  const statements = [];
  const optional=new Set(optionalRules.map(item=>canonical([item.kind,item.schema,item.name,item.arguments])));
  const append=(item,sql)=>statements.push(optional.has(canonical([item.kind,item.schema,item.name,item.arguments]))
    ?`DO $bonni_optional$ BEGIN IF EXISTS(${existingObjectSql(item)}) THEN EXECUTE ${literal(sql)};END IF;END $bonni_optional$;`:sql);
  const priority = { schema:0,type:1,table:2,sequence:3,function:4 };
  for (const item of security.filter(item => item.kind !== 'column' && item.kind !== 'default').sort((a,b)=>priority[a.kind]-priority[b.kind])) {
    const qualified = q(item.schema) + '.' + q(item.name);
    const object = item.kind === 'schema' ? 'SCHEMA ' + q(item.schema) : item.kind === 'function' ? `FUNCTION ${qualified}(${item.arguments})`
      : item.kind === 'type' ? 'TYPE ' + qualified : item.kind === 'sequence' ? 'SEQUENCE ' + qualified : 'TABLE ' + qualified;
    append(item,`ALTER ${object} OWNER TO ${q(item.owner)};`);
    // Drop every current grant, including installer defaults, before replaying
    // the exact effective source ACL. Object names/arguments came from the
    // frozen target catalog and are bound by the external sealed plan.
    const roles = [...new Set(['PUBLIC', ...item.acl.map(entry => entry.grantee)])];
    for (const role of roles) append(item,`REVOKE ALL ON ${object} FROM ${role === 'PUBLIC' ? 'PUBLIC' : q(role)};`);
    append(item,grants(item.acl, 'ON ' + object));
  }
  for (const item of security.filter(item => item.kind === 'column')) {
    const table = q(item.schema) + '.' + q(item.name), column = q(item.arguments);
    for (const entry of item.acl) {
      if (!['SELECT','INSERT','UPDATE','REFERENCES'].includes(entry.privilege)) fail('RESTORE_ACL_INVALID');
      append(item,`GRANT ${entry.privilege} (${column}) ON TABLE ${table} TO ${entry.grantee === 'PUBLIC' ? 'PUBLIC' : q(entry.grantee)}${entry.grantable ? ' WITH GRANT OPTION' : ''};`);
    }
  }
  const defaults = { r: 'TABLES', S: 'SEQUENCES', f: 'FUNCTIONS', T: 'TYPES', n: 'SCHEMAS' };
  for (const item of security.filter(item => item.kind === 'default')) {
    if (!defaults[item.name]) fail('RESTORE_ACL_INVALID');
    const prefix = `ALTER DEFAULT PRIVILEGES FOR ROLE ${q(item.owner)}${item.schema === '*' ? '' : ' IN SCHEMA ' + q(item.schema)} `;
    statements.push(prefix + `REVOKE ALL ON ${defaults[item.name]} FROM PUBLIC;`);
    for (const entry of item.acl) {
      if (!PRIVILEGES.has(entry.privilege)) fail('RESTORE_ACL_INVALID');
      statements.push(prefix + `GRANT ${entry.privilege} ON ${defaults[item.name]} TO ${entry.grantee === 'PUBLIC' ? 'PUBLIC' : q(entry.grantee)}${entry.grantable ? ' WITH GRANT OPTION' : ''};`);
    }
  }
  return statements.join('\n');
}
function baseObjectSetSql(security,optionalRules=[]){
  const optional=new Set(optionalRules.map(item=>canonical([item.kind,item.schema,item.name,item.arguments])));
  const expected=security.filter(item=>item.kind!=='column'&&item.kind!=='default').map(item=>[item.kind,item.schema,item.name,item.arguments]);
  const required=expected.filter(key=>!optional.has(canonical(key)));
  // The trusted app hook may add its fixed capture objects after this gate.
  // It must not accidentally authorize unrelated stale objects from a dump.
  return `DO $bonni_base_objects$ DECLARE actual jsonb; expected jsonb:=${literal(canonical(expected))}::jsonb; required jsonb:=${literal(canonical(required))}::jsonb; BEGIN
    IF EXISTS(SELECT 1 FROM pg_foreign_table) OR EXISTS(SELECT 1 FROM pg_subscription) OR EXISTS(SELECT 1 FROM pg_publication)
      OR EXISTS(SELECT 1 FROM pg_extension WHERE extname<>'plpgsql') OR EXISTS(SELECT 1 FROM pg_policy)
      OR EXISTS(SELECT 1 FROM pg_class WHERE relrowsecurity OR relforcerowsecurity OR relkind='c')
      OR EXISTS(SELECT 1 FROM pg_event_trigger) OR EXISTS(SELECT 1 FROM pg_largeobject_metadata) OR EXISTS(SELECT 1 FROM pg_seclabel)
      OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND p.prokind='p')
      THEN RAISE EXCEPTION 'RESTORE_TARGET_EXTERNAL_OR_UNSUPPORTED_OBJECTS'; END IF;
    SELECT COALESCE(jsonb_agg(jsonb_build_array(kind,schema,name,arguments)),'[]'::jsonb) INTO actual FROM (
      SELECT 'schema' AS kind,n.nspname AS schema,n.nspname AS name,'' AS arguments FROM pg_namespace n WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema'
      UNION ALL SELECT 'table',n.nspname,c.relname,'' FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND c.relkind IN('r','p','v','m')
      UNION ALL SELECT 'sequence',n.nspname,c.relname,'' FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND c.relkind='S'
      UNION ALL SELECT 'function',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND p.prokind IN('f','w')
      UNION ALL SELECT 'type',n.nspname,t.typname,'' FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND t.typtype IN('e','d')
    ) objects WHERE schema<>'_bonni_restore';
    IF NOT (actual @> required AND actual <@ expected) THEN RAISE EXCEPTION 'RESTORE_BASE_OBJECT_SET_MISMATCH'; END IF;
    IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='_bonni_restore' AND (c.relkind NOT IN('r','i') OR (c.relkind='r' AND c.relname<>'completion')))
      OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='_bonni_restore') THEN RAISE EXCEPTION 'RESTORE_RECEIPT_SECURITY_MISMATCH'; END IF;
  END $bonni_base_objects$;`;
}
function verifiedExtraObjects(target,scripts){
  if(scripts.some(script=>!script||!Array.isArray(script.extraObjects||[])))fail('RESTORE_APP_SECURITY_RULE_INVALID');
  const rules=scripts.flatMap(script=>script.extraObjects||[]),keys=new Set();
  const existingRoles=new Set([target.owner,...target.acl.map(item=>item.grantee),...target.security.flatMap(item=>[item.owner,...item.acl.map(acl=>acl.grantee)])]);
  if(rules.length>512)fail('RESTORE_APP_SECURITY_RULE_INVALID');
  for(const rule of rules){
    if(!rule||Object.keys(rule).some(key=>!['kind','schema','name','arguments','owner','grants'].includes(key))
      ||!['schema','table','sequence','function','column','type'].includes(rule.kind)||typeof rule.arguments!=='string'||rule.arguments.length>8192
      ||!Array.isArray(rule.grants)||rule.grants.length>64)fail('RESTORE_APP_SECURITY_RULE_INVALID');
    identifier(rule.schema);identifier(rule.name);identifier(rule.owner);
    const domain=target.domains.find(name=>rule.schema===name||rule.schema===name+'_mirror');
    const owning=target.security.find(item=>item.kind==='schema'&&item.schema===domain);
    if(!owning||rule.owner!==owning.owner||rule.kind!=='function'&&rule.kind!=='column'&&rule.arguments!=='')fail('RESTORE_APP_SECURITY_OWNER_INVALID');
    const key=canonical([rule.kind,rule.schema,rule.name,rule.arguments]);if(keys.has(key))fail('RESTORE_APP_SECURITY_RULE_DUPLICATE');keys.add(key);
    for(const grant of rule.grants)if(!grant||Object.keys(grant).some(key=>!['grantee','privilege','grantable'].includes(key))||!existingRoles.has(grant.grantee)
      ||grant.grantee==='PUBLIC'||grant.grantee===rule.owner||!PRIVILEGES.has(grant.privilege)||grant.grantable!==false)fail('RESTORE_APP_SECURITY_GRANT_INVALID');
  }
  return rules;
}
function matchesRule(actual,rule){
  if(!actual||actual.owner!==rule.owner)return false;
  const normalize=grants=>grants.map(item=>({grantee:item.grantee,privilege:item.privilege,grantable:item.grantable})).sort((a,b)=>canonical(a).localeCompare(canonical(b),'en'));
  return equal(normalize(actual.acl.filter(item=>item.grantee!==rule.owner)),normalize(rule.grants));
}

function createDriver(options, backup = false) {
  const maintenance = connection(options.maintenanceUrl);
  let lease = null, observedClusterId = null;
  const checkpoint = async event => { await options.checkpoint?.(Object.freeze(event)); };
  function environment(database) {
    // libpq aliases/services must not replace the target sealed by inspect.
    // In particular an empty PGSERVICEFILE is not the same as an unset one.
    const inherited=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('PG')&&key!=='PSQLRC'));
    return { ...inherited, PGHOST: maintenance.host, PGPORT: maintenance.port, PGUSER: maintenance.user,
      PGPASSWORD: decodeURIComponent(maintenance.url.password), PGDATABASE: database, PGCONNECT_TIMEOUT: '10',
      PGSSLMODE: !maintenance.url.searchParams.has('sslmode')||maintenance.url.searchParams.get('sslmode')==='disable'?'disable':'verify-full',PGOPTIONS:'-c search_path=pg_catalog' };
  }
  async function connect(database = maintenance.database) {
    // Keep database names as literal fields. URL parsers differ on reserved
    // percent encodings, so a derived URL is not an authoritative OID binding.
    const client = new pg.Client({ host:maintenance.host,port:Number(maintenance.port),user:maintenance.user,password:decodeURIComponent(maintenance.url.password),database,
      ssl:!maintenance.url.searchParams.has('sslmode')||maintenance.url.searchParams.get('sslmode')==='disable'?false:{rejectUnauthorized:true},connectionTimeoutMillis: 10000,
      application_name: 'bonni-restore-maintenance',options:'-c search_path=pg_catalog', statement_timeout: 120000 });
    client.on('error', () => {}); await client.connect();
    try {const actual=await cluster(client);if(observedClusterId&&actual!==observedClusterId)fail('RESTORE_CLUSTER_MISMATCH');observedClusterId=actual;return client;}
    catch(error){await client.end();throw error;}
  }
  async function control(work) {
    const client = await connect();
    try { return await work(client); } finally { await client.end(); }
  }
  async function cluster(client) {
    const role = (await client.query(`SELECT current_user AS role,session_user AS session_role,r.rolsuper FROM pg_roles r WHERE rolname=current_user`)).rows[0];
    if (!role?.rolsuper || role.role !== maintenance.user || role.session_role !== maintenance.user) fail('RESTORE_MAINTENANCE_AUTHORITY_REQUIRED');
    const identity=(await client.query('SELECT system_identifier::text AS id,pg_is_in_recovery() AS recovery FROM pg_control_system()')).rows[0];
    if(identity.recovery)fail('RESTORE_STANDBY_MAINTENANCE_UNSUPPORTED');return identity.id;
  }
  function owned(plan) {
    validatePlan(plan, maintenance, backup);
    if (!lease || lease.opId !== plan.opId || lease.planHash !== plan.planHash||lease.binding!==hash(plan)) fail('RESTORE_DRIVER_LEASE_REQUIRED');
  }
  async function inspect(targets) {
    if (!Array.isArray(targets) || !targets.length) fail('RESTORE_TARGETS_REQUIRED');
    const keys = new Set(), databases = new Set();
    return control(async client => {
      // The mandatory safety archive needs all three real client programs.
      // Reject missing/incompatible tools before persisting any writer fence.
      await toolVersions(client,true);
      const clusterId = await cluster(client), bound = [];
      for (const target of targets) {
        targetInput(target, maintenance, backup);
        if (keys.has(target.key) || databases.has(target.database)) fail('RESTORE_TARGETS_NOT_DEDUPLICATED');
        keys.add(target.key); databases.add(target.database);
        const record = await databaseRecord(client, target.database);
        if (!record || !record.allowConnections || record.provider !== 'c') fail('RESTORE_TARGET_UNSUPPORTED');
        const prepared = await client.query('SELECT count(*)::int AS count FROM pg_prepared_xacts WHERE database=$1',[target.database]);
        if (prepared.rows[0].count) fail('RESTORE_PREPARED_TRANSACTIONS_PRESENT');
        const domain = await connect(target.database);
        try {
          const unsupported = (await domain.query(`SELECT (EXISTS(SELECT 1 FROM pg_foreign_table) OR EXISTS(SELECT 1 FROM pg_subscription)
            OR EXISTS(SELECT 1 FROM pg_extension WHERE extname<>'plpgsql') OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' AND p.prokind='p')
            OR EXISTS(SELECT 1 FROM pg_policy) OR EXISTS(SELECT 1 FROM pg_class WHERE relrowsecurity OR relforcerowsecurity OR relkind='c')
            OR EXISTS(SELECT 1 FROM pg_publication) OR EXISTS(SELECT 1 FROM pg_event_trigger) OR EXISTS(SELECT 1 FROM pg_largeobject_metadata)
            OR EXISTS(SELECT 1 FROM pg_seclabel)) AS present`)).rows[0].present;
          if (unsupported) fail('RESTORE_TARGET_EXTERNAL_OR_UNSUPPORTED_OBJECTS');
          const security = await objectSecurity(domain);
          bound.push({ ...target, clusterId, originalOid: record.oid, owner: record.owner, ownerOid: record.ownerOid,
            acl: record.acl, connectionLimit: record.connectionLimit, encoding: record.encoding, collate: record.collate,
            ctype: record.ctype, provider: record.provider, settings:record.settings, security, securityHash: hash(security) });
        } finally { await domain.end(); }
      }
      return bound;
    });
  }
  async function acquire(plan) {
    validatePlan(plan, maintenance, backup);
    if (lease) fail('RESTORE_DRIVER_ALREADY_ACQUIRED');
    const client = await connect();
    try {
      const clusterId = await cluster(client);
      if (plan.targets.some(target => target.clusterId !== clusterId)) fail('RESTORE_CLUSTER_MISMATCH');
      const locked = await client.query("SELECT pg_try_advisory_lock(1826745121,172081) AS locked");
      if (!locked.rows[0].locked) fail('RESTORE_DRIVER_BUSY');
      lease = { client, opId: plan.opId, planHash: plan.planHash,binding:hash(plan) };
    } catch (error) { await client.end(); throw error; }
    const current = lease;
    return async () => {
      if (lease !== current) return;
      lease = null;
      try { await current.client.query('SELECT pg_advisory_unlock(1826745121,172081)'); } finally { await current.client.end(); }
    };
  }
  async function publicationState(plan, staged = []) {
    owned(plan);
    const client = lease.client, states = [];
    for (const target of plan.targets) {
      const record = await databaseRecord(client, target.database);
      if (record?.oid === target.originalOid) { states.push('original'); continue; }
      const saved = staged.find(item => item.key === target.key), expected = names(plan,target);
      const quarantine = await databaseRecord(client, expected.quarantineDatabase);
      if (saved && record?.oid === saved.shadowOid && quarantine?.oid === target.originalOid && !quarantine.allowConnections) states.push('published');
      else fail('RESTORE_PUBLICATION_OID_MISMATCH');
    }
    if (new Set(states).size !== 1) fail('RESTORE_PUBLICATION_MIXED_STATE');
    return states[0];
  }
  async function fence(plan) {
    owned(plan);
    if (await publicationState(plan,[]) !== 'original') fail('RESTORE_ALREADY_PUBLISHED');
    const client = lease.client;
    await client.query('BEGIN');
    try {
      for (const target of plan.targets) await client.query(`ALTER DATABASE ${q(target.database)} ALLOW_CONNECTIONS false`);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    for (const target of plan.targets) {
      const prepared = await client.query('SELECT count(*)::int AS count FROM pg_prepared_xacts WHERE database=$1',[target.database]);
      if (prepared.rows[0].count) fail('RESTORE_PREPARED_TRANSACTIONS_PRESENT');
      await client.query('SELECT pg_terminate_backend(pid,1000) FROM pg_stat_activity WHERE datid=$1::oid',[target.originalOid]);
      const remaining = await client.query('SELECT count(*)::int AS count FROM pg_stat_activity WHERE datid=$1::oid',[target.originalOid]);
      if (remaining.rows[0].count) fail('RESTORE_DATABASE_PARTICIPANTS_REMAIN');
      const after = await client.query('SELECT count(*)::int AS count FROM pg_prepared_xacts WHERE database=$1',[target.database]);
      if (after.rows[0].count) fail('RESTORE_PREPARED_TRANSACTIONS_PRESENT');
    }
    await checkpoint({ phase:'databases-fenced',opId:plan.opId,planHash:plan.planHash });
  }
  async function assertOriginalBindings(plan,requireFence) {
    owned(plan);
    for (const target of plan.targets) {
      const record = await databaseRecord(lease.client,target.database);
      const capture=target.captureDatabaseCatalog||target;
      if (record?.oid !== target.originalOid ||requireFence&&record.allowConnections || record.ownerOid !== capture.ownerOid
        ||record.connectionLimit!==capture.connectionLimit||record.encoding!==target.encoding||record.collate!==target.collate||record.ctype!==target.ctype||record.provider!==target.provider
        || !equal(record.acl,capture.acl)||!equal(record.settings,capture.settings)) fail('RESTORE_ORIGINAL_FENCE_CHANGED');
      if(requireFence||!record.allowConnections){
        const pending = await lease.client.query('SELECT count(*)::int AS count FROM pg_prepared_xacts WHERE database=$1',[target.database]);
        const sessions = await lease.client.query('SELECT count(*)::int AS count FROM pg_stat_activity WHERE datid=$1::oid',[target.originalOid]);
        if (pending.rows[0].count || sessions.rows[0].count) fail('RESTORE_DATABASE_NOT_QUIESCENT');
      }
    }
  }
  const assertFenced=plan=>assertOriginalBindings(plan,true);
  async function toolVersions(client=lease.client,includeDump=false) {
    const pgRestore = await runTool(options.tools.pgRestore,['--version'],environment(maintenance.database),true);
    const psql = await runTool(options.tools.psql,['--version'],environment(maintenance.database),true);
    const major = Number((await client.query('SHOW server_version_num')).rows[0].server_version_num)/10000|0;
    const versions=[['pg_restore',pgRestore],['psql',psql]];
    if(includeDump){if(!options.tools.pgDump)fail('RESTORE_TOOL_PATH_INVALID');versions.push(['pg_dump',await runTool(options.tools.pgDump,['--version'],environment(maintenance.database),true)]);}
    if (!versions.every(([program,text]) => new RegExp('^'+program+' \\(PostgreSQL\\) '+major+'\\.').test(text))) fail('RESTORE_POSTGRES_TOOL_MAJOR_MISMATCH');
    return major;
  }
  function marker(plan,target,purpose) { return canonical({ schema:VERSION,purpose,opId:plan.opId,planHash:plan.planHash,key:target.key,originalOid:target.originalOid }); }
  function publishedMarker(plan,target,staged){return canonical({schema:VERSION,purpose:'published',opId:plan.opId,planHash:plan.planHash,key:target.key,
    originalOid:target.originalOid,shadowOid:staged.shadowOid,receiptSha256:hash(staged.receipt)});}
  async function makePrivateDatabase(plan,target,name,purpose,template='template0') {
    const client=lease.client, expected=marker(plan,target,purpose);
    let record=await databaseRecord(client,name);
    if (record) {
      if (record.marker!==expected || record.owner!==maintenance.user || record.acl.some(item=>item.privilege==='CONNECT'&&item.grantee!==maintenance.user)) fail('RESTORE_PRIVATE_DATABASE_COLLISION');
      await client.query(`ALTER DATABASE ${q(name)} ALLOW_CONNECTIONS false`);
      await client.query('SELECT pg_terminate_backend(pid,1000) FROM pg_stat_activity WHERE datid=$1::oid',[record.oid]);
      if((await client.query('SELECT count(*)::int AS count FROM pg_stat_activity WHERE datid=$1::oid',[record.oid])).rows[0].count)fail('RESTORE_PRIVATE_PARTICIPANTS_REMAIN');
      await client.query(`ALTER DATABASE ${q(name)} ALLOW_CONNECTIONS true`);
      return record;
    }
    await checkpoint({phase:'private-database-intent',opId:plan.opId,key:target.key,database:name,purpose});
    await client.query(`CREATE DATABASE ${q(name)} WITH TEMPLATE ${q(template)} OWNER ${q(maintenance.user)} ALLOW_CONNECTIONS false${template==='template0' ? ` ENCODING ${literal(target.encoding)} LC_COLLATE ${literal(target.collate)} LC_CTYPE ${literal(target.ctype)} LOCALE_PROVIDER libc` : ''}`);
    // CREATE DATABASE cannot share a transaction with the marker. A crash in
    // this narrow gap leaves an unmarked, nonconnectable database and fails
    // closed on retry; it is never adopted or overwritten heuristically.
    await client.query('BEGIN');
    try {
      await client.query(`REVOKE ALL ON DATABASE ${q(name)} FROM PUBLIC`);
      await client.query(`COMMENT ON DATABASE ${q(name)} IS ${literal(expected)}`);
      await client.query(`ALTER DATABASE ${q(name)} ALLOW_CONNECTIONS true`);
      await client.query('COMMIT');
    } catch(error) {await client.query('ROLLBACK');throw error;}
    record=await databaseRecord(client,name);
    await checkpoint({phase:'private-database-created',opId:plan.opId,key:target.key,database:name,oid:record.oid,purpose});
    return record;
  }
  function receiptFor(plan,target,shadowOid,hookHash,extraObjects) {
    return {schema:VERSION,opId:plan.opId,planHash:plan.planHash,manifestHash:plan.manifestHash,key:target.key,
      clusterId:target.clusterId,originalOid:target.originalOid,shadowOid,dumpSha256:target.dumpSha256,securityHash:target.securityHash,hookHash,extraObjects};
  }
  function assertReceipt(plan,target,staged){
    if(!staged||!HASH.test(staged.receipt?.hookHash)||!Array.isArray(staged.receipt.extraObjects)
      ||!equal(staged.receipt,receiptFor(plan,target,staged.shadowOid,staged.receipt.hookHash,verifiedExtraObjects(target,[{extraObjects:staged.receipt.extraObjects}]))))fail('RESTORE_RECEIPT_BINDING_MISMATCH');
  }
  async function readReceipt(database,opId) {
    const client=await connect(database);
    try {
      const present=(await client.query("SELECT to_regclass('_bonni_restore.completion') AS table_name")).rows[0].table_name;
      if(!present)return null;
      const structure=(await client.query(`SELECT c.relkind,c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner) AS owner,
        pg_get_userbyid(n.nspowner) AS schema_owner,
        ${aclSql('c.relacl','r','c.relowner')} AS acl,${aclSql('n.nspacl','n','n.nspowner')} AS schema_acl,
        EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) AS custom_trigger,
        EXISTS(SELECT 1 FROM pg_rewrite r WHERE r.ev_class=c.oid) AS custom_rule,
        (SELECT count(*)::int FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p' AND k.conkey=ARRAY[1]::smallint[]) AS primary_key,
        (SELECT count(*)::int FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype<>'n') AS constraints,
        (SELECT jsonb_agg(jsonb_build_object('name',a.attname,'type',a.atttypid::regtype::text,'required',a.attnotnull) ORDER BY a.attnum)
          FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.oid='_bonni_restore.completion'::regclass`)).rows[0];
      if(!structure||structure.relkind!=='r'||structure.relrowsecurity||structure.relforcerowsecurity||structure.custom_trigger||structure.custom_rule
        ||structure.owner!==maintenance.user||structure.schema_owner!==maintenance.user
        ||structure.primary_key!==1||structure.constraints!==1
        ||structure.acl.some(item=>item.grantee!==maintenance.user)||structure.schema_acl.some(item=>item.grantee!==maintenance.user)
        ||!equal(structure.columns,[{name:'op_id',type:'uuid',required:true},{name:'receipt',type:'jsonb',required:true}]))fail('RESTORE_RECEIPT_SECURITY_MISMATCH');
      return (await client.query('SELECT receipt FROM _bonni_restore.completion WHERE op_id=$1',[opId])).rows[0]?.receipt || null;
    } finally {await client.end();}
  }
  async function verifyObjectSecurity(database,target,rules=[]) {
    const client=await connect(database);
    try {
      const actual=await objectSecurity(client), key=item=>canonical([item.kind,item.schema,item.name,item.arguments]);
      const lookup=new Map(actual.map(item=>[key(item),item]));
      const byRule=new Map(rules.map(item=>[key(item),item]));
      for (const item of target.security) if(!equal(lookup.get(key(item)),item))fail('RESTORE_OBJECT_SECURITY_MISMATCH');
      const expected=new Set(target.security.map(key));
      const extra=actual.filter(item=>!expected.has(key(item)));
      if (extra.some(item=>!byRule.has(key(item))||!matchesRule(item,byRule.get(key(item))))) fail('RESTORE_UNDECLARED_RESTORED_OBJECT');
      if(rules.some(rule=>!matchesRule(lookup.get(key(rule)),rule)))fail('RESTORE_DECLARED_APP_OBJECT_MISSING');
    } finally {await client.end();}
  }
  async function stage(plan,target) {
    await assertFenced(plan); await toolVersions();
    if (!plan.targets.some(item=>equal(item,target))) fail('RESTORE_TARGET_NOT_IN_PLAN');
    const named=names(plan,target), record=await makePrivateDatabase(plan,target,named.shadowDatabase,'stage');
    const scripts=await options.beforeReceipt?.({plan,target,shadowOid:record.oid,targetUuid:targetUuid(plan,target)}) || [];
    if (!Array.isArray(scripts)||scripts.length>32) fail('RESTORE_APP_SQL_INVALID');
    const extraObjects=verifiedExtraObjects(target,scripts),hookHash=hash(scripts.map(item=>({sha256:item.sha256,variables:item.variables||{},extraObjects:item.extraObjects||[]})));
    const receipt=receiptFor(plan,target,record.oid,hookHash,extraObjects), saved=await readReceipt(named.shadowDatabase,plan.opId);
    const result={key:target.key,originalOid:target.originalOid,shadowOid:record.oid,...named,receipt};
    if (saved) {
      if (!equal(saved,receipt)) fail('RESTORE_STAGE_RECEIPT_MISMATCH');
      await verifyObjectSecurity(named.shadowDatabase,target,extraObjects);
      return result;
    }
    const empty=await connect(named.shadowDatabase);
    try {if ((await objectSecurity(empty)).some(item=>item.kind!=='schema'||item.schema!=='public')) fail('RESTORE_SHADOW_INCOMPLETE_OR_OCCUPIED');}
    finally {await empty.end();}
    const temporary=await fs.mkdtemp(path.join(tmpdir(),'bonni-restore-stage-'));
    try {
      const dump=path.join(temporary,'source.dump'), sql=path.join(temporary,'restore.sql');
      await snapshotFile(target.dumpPath,target.dumpSha256,dump);
      await fs.writeFile(sql,'',{mode:0o600,flag:'wx'});
      await runTool(options.tools.pgRestore,['--exit-on-error','--no-owner','--no-privileges','--file',sql,dump],environment(named.shadowDatabase));
      const securityFile=path.join(temporary,'security.sql'); await fs.writeFile(securityFile,baseObjectSetSql(target.security,extraObjects)+'\n'+rebindSecuritySql(target.security,extraObjects),{mode:0o600,flag:'wx'});
      const files=[sql,securityFile], args=['--no-psqlrc','--quiet','--single-transaction','--set=ON_ERROR_STOP=1',
        '--set=restore_operation_id='+plan.opId,'--set=restore_plan_sha='+plan.planHash,
        '--set=restore_shadow_oid='+record.oid,'--set=restore_target_uuid='+targetUuid(plan,target)];
      for (const [index,script] of scripts.entries()) {
        if (!HASH.test(script.sha256)||!path.isAbsolute(script.path)) fail('RESTORE_APP_SQL_INVALID');
        const file=path.join(temporary,'app-'+index+'.sql');await snapshotFile(script.path,script.sha256,file,8*1024*1024);files.push(file);
        for (const [key,value] of Object.entries(script.variables||{})) {
          if (!/^app_[a-z][a-z0-9_]{0,62}$/.test(key)||typeof value!=='string'||value.includes('\0')||value.length>8192) fail('RESTORE_APP_SQL_VARIABLE_INVALID');
          args.push('--set='+key+'='+value);
        }
      }
      const receiptFile=path.join(temporary,'receipt.sql');
      await fs.writeFile(receiptFile,`CREATE SCHEMA IF NOT EXISTS _bonni_restore AUTHORIZATION ${q(maintenance.user)};
        REVOKE ALL ON SCHEMA _bonni_restore FROM PUBLIC;
        CREATE TABLE IF NOT EXISTS _bonni_restore.completion(op_id UUID PRIMARY KEY,receipt JSONB NOT NULL);
        REVOKE ALL ON _bonni_restore.completion FROM PUBLIC;
        INSERT INTO _bonni_restore.completion VALUES(${literal(plan.opId)}::uuid,${literal(canonical(receipt))}::jsonb);`,{mode:0o600,flag:'wx'});
      files.push(receiptFile); for(const file of files) args.push('--file',file);
      await checkpoint({phase:'stage-transaction-intent',opId:plan.opId,key:target.key,shadowOid:record.oid});
      await runTool(options.tools.psql,args,environment(named.shadowDatabase));
      if (!equal(await readReceipt(named.shadowDatabase,plan.opId),receipt)) fail('RESTORE_STAGE_RECEIPT_MISSING');
      await verifyObjectSecurity(named.shadowDatabase,target,extraObjects);
      await checkpoint({phase:'stage-committed',opId:plan.opId,key:target.key,shadowOid:record.oid});
      return result;
    } finally {await fs.rm(temporary,{recursive:true,force:true});}
  }
  async function publish(plan,staged) {
    owned(plan);
    if (await publicationState(plan,staged)==='published') {await verifyPublication(plan,staged);if(!options.deferRelease)await releasePublished(plan,staged);return;}
    await assertFenced(plan);
    if (staged.length!==plan.targets.length) fail('RESTORE_STAGE_SET_INCOMPLETE');
    for (const target of plan.targets) {
      const item=staged.find(item=>item.key===target.key), named=names(plan,target);
      assertReceipt(plan,target,item);
      // A failure before catalog COMMIT can leave a completed private shadow
      // nonconnectable. Reopen only our marker/OID-bound stage for validation;
      // the original cohort remains fenced throughout this retry.
      const current=await makePrivateDatabase(plan,target,named.shadowDatabase,'stage');
      if(current.oid!==item.shadowOid)fail('RESTORE_STAGE_OID_MISMATCH');
      if (!item||!equal({shadowDatabase:item.shadowDatabase,quarantineDatabase:item.quarantineDatabase},named)
        ||item.originalOid!==target.originalOid||!equal(await readReceipt(item.shadowDatabase,plan.opId),item.receipt)) fail('RESTORE_STAGE_BINDING_MISMATCH');
      const shadow=await databaseRecord(lease.client,item.shadowDatabase);
      if (shadow?.oid!==item.shadowOid||shadow.marker!==marker(plan,target,'stage')) fail('RESTORE_STAGE_OID_MISMATCH');
      await verifyObjectSecurity(item.shadowDatabase,target,item.receipt.extraObjects);
      await lease.client.query(`ALTER DATABASE ${q(item.shadowDatabase)} ALLOW_CONNECTIONS false`);
      await lease.client.query('SELECT pg_terminate_backend(pid,1000) FROM pg_stat_activity WHERE datid=$1::oid',[item.shadowOid]);
      if ((await lease.client.query('SELECT count(*)::int AS count FROM pg_stat_activity WHERE datid=$1::oid',[item.shadowOid])).rows[0].count) fail('RESTORE_SHADOW_PARTICIPANTS_REMAIN');
    }
    await checkpoint({phase:'catalog-commit-intent',opId:plan.opId,planHash:plan.planHash});
    await lease.client.query('BEGIN');
    try {
      await lease.client.query("SET LOCAL lock_timeout='1s'");
      for (const target of plan.targets) {
        const item=staged.find(item=>item.key===target.key);
        await lease.client.query(`ALTER DATABASE ${q(target.database)} RENAME TO ${q(item.quarantineDatabase)}`);
        await lease.client.query(`ALTER DATABASE ${q(item.shadowDatabase)} RENAME TO ${q(target.database)}`);
        await lease.client.query(`ALTER DATABASE ${q(target.database)} OWNER TO ${q(target.owner)}`);
        for (const role of new Set(['PUBLIC',maintenance.user,target.owner,...target.acl.map(item=>item.grantee)])) await lease.client.query(`REVOKE ALL ON DATABASE ${q(target.database)} FROM ${role==='PUBLIC'?'PUBLIC':q(role)}`);
        await lease.client.query(grants(target.acl,'ON DATABASE '+q(target.database)));
        for(const settings of target.settings){
          const prefix=settings.roleOid===0?`ALTER DATABASE ${q(target.database)}`:`ALTER ROLE ${q(settings.role)} IN DATABASE ${q(target.database)}`;
          for(const setting of settings.values){
            const separator=setting.indexOf('=');if(separator<1)fail('RESTORE_DATABASE_SETTING_INVALID');const name=setting.slice(0,separator);
            const previous=(await lease.client.query('SELECT pg_catalog.current_setting($1,true) AS value',[name])).rows[0].value;
            await lease.client.query('SELECT pg_catalog.set_config($1,$2,true)',[name,setting.slice(separator+1)]);
            await lease.client.query(`${prefix} SET ${q(name)} FROM CURRENT`);
            await lease.client.query('SELECT pg_catalog.set_config($1,$2,true)',[name,previous]);
          }
        }
        await lease.client.query(`ALTER DATABASE ${q(target.database)} CONNECTION LIMIT ${Number(target.connectionLimit)}`);
        // The catalog proof binds the receipt that was really read while this
        // private shadow was still connectable. Closed-stage resume never
        // needs to weaken ALLOW_CONNECTIONS merely to reread that same row.
        await lease.client.query(`COMMENT ON DATABASE ${q(target.database)} IS ${literal(publishedMarker(plan,target,item))}`);
        if(!options.deferRelease)await lease.client.query(`ALTER DATABASE ${q(target.database)} ALLOW_CONNECTIONS true`);
      }
      await lease.client.query('COMMIT');
    } catch(error) {await lease.client.query('ROLLBACK').catch(()=>{});throw error;}
    await checkpoint({phase:'catalog-committed',opId:plan.opId,planHash:plan.planHash});
    if(options.deferRelease)await verifyPublication(plan,staged);else await verify(plan,staged);
  }
  async function verifyPublication(plan,staged) {
    owned(plan);
    if (await publicationState(plan,staged)!=='published') fail('RESTORE_NOT_PUBLISHED');
    if(!Array.isArray(staged)||staged.length!==plan.targets.length||new Set(staged.map(item=>item.key)).size!==staged.length)fail('RESTORE_STAGE_SET_INCOMPLETE');
    const flags=[];
    for (const target of plan.targets) {
      const saved=staged.find(item=>item.key===target.key), actual=await databaseRecord(lease.client,target.database);
      assertReceipt(plan,target,saved);
      if (!saved||actual.oid!==saved.shadowOid||actual.ownerOid!==target.ownerOid
        ||actual.connectionLimit!==target.connectionLimit||!equal(actual.acl,target.acl)
        ||!equal(actual.settings,target.settings)||actual.encoding!==target.encoding||actual.collate!==target.collate||actual.ctype!==target.ctype||actual.provider!==target.provider
        ||actual.marker!==publishedMarker(plan,target,saved))fail('RESTORE_COMPLETION_MISMATCH');
      if(actual.allowConnections){if(!equal(await readReceipt(target.database,plan.opId),saved.receipt))fail('RESTORE_COMPLETION_MISMATCH');}
      else if((await lease.client.query('SELECT count(*)::int AS count FROM pg_stat_activity WHERE datid=$1::oid',[saved.shadowOid])).rows[0].count)fail('RESTORE_CLOSED_PUBLICATION_PARTICIPANTS');
      flags.push(actual.allowConnections);
      // Completed databases may legitimately gain new business revisions and
      // normal app migrations. Only immutable receipt/OID and critical DB
      // security are completion invariants; stage security was checked before
      // publication while every application writer was still excluded.
    }
    if(new Set(flags).size!==1)fail('RESTORE_RELEASE_MIXED_STATE');
    return {verified:true,planHash:plan.planHash,opId:plan.opId,manifestHash:plan.manifestHash,connectionsReleased:flags[0],targets:staged.map(item=>({key:item.key,originalOid:item.originalOid,oid:item.shadowOid}))};
  }
  async function releaseState(plan,staged){return(await verifyPublication(plan,staged)).connectionsReleased?'released':'closed';}
  async function releasePublished(plan,staged){
    const before=await verifyPublication(plan,staged);
    if(!before.connectionsReleased){
      await lease.client.query('BEGIN');
      try{for(const target of plan.targets)await lease.client.query(`ALTER DATABASE ${q(target.database)} ALLOW_CONNECTIONS true`);await lease.client.query('COMMIT');}
      catch(error){await lease.client.query('ROLLBACK').catch(()=>{});throw error;}
      await checkpoint({phase:'connections-released',opId:plan.opId,planHash:plan.planHash});
    }
    return verify(plan,staged);
  }
  async function verify(plan,staged){
    const proof=await verifyPublication(plan,staged);if(!proof.connectionsReleased)fail('RESTORE_PUBLICATION_NOT_RELEASED');return proof;
  }
  async function snapshot(plan,target,outputPath) {
    await assertFenced(plan); await toolVersions();
    if (!plan.targets.some(item=>equal(item,target))||!path.isAbsolute(outputPath)||!options.tools.pgDump) fail('RESTORE_SNAPSHOT_ARGUMENT_INVALID');
    const version=await runTool(options.tools.pgDump,['--version'],environment(maintenance.database),true);
    const major=Number((await lease.client.query('SHOW server_version_num')).rows[0].server_version_num)/10000|0;
    if(Number(/PostgreSQL\)?\s+(\d+)/.exec(version)?.[1])!==major)fail('RESTORE_POSTGRES_TOOL_MAJOR_MISMATCH');
    const receiptPath=outputPath+'.receipt.json';
    const receiptHandle=await fs.open(receiptPath,constants.O_RDONLY|constants.O_NOFOLLOW).catch(error=>error.code==='ENOENT'?null:Promise.reject(error));
    let existing=null;
    if(receiptHandle)try{const stat=await receiptHandle.stat();if(!stat.isFile()||stat.nlink!==1||stat.size>65536)fail('RESTORE_SNAPSHOT_RECEIPT_UNSAFE');existing=JSON.parse(await receiptHandle.readFile('utf8'));}finally{await receiptHandle.close();}
    if(existing){
      const stat=await fs.lstat(outputPath);
      if(existing.schema!=='bonni.postgres-snapshot/v1'||existing.opId!==plan.opId||existing.planHash!==plan.planHash
        ||existing.key!==target.key||existing.originalOid!==target.originalOid||existing.clusterId!==target.clusterId||existing.outputPath!==outputPath
        ||!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==existing.sizeBytes||await fileHash(outputPath)!==existing.dumpSha256)fail('RESTORE_SNAPSHOT_RECEIPT_MISMATCH');
      await runTool(options.tools.pgRestore,['--list',outputPath],environment(maintenance.database));return existing;
    }
    if(await fs.lstat(outputPath).then(()=>true,error=>error.code==='ENOENT'?false:Promise.reject(error)))fail('RESTORE_SNAPSHOT_OUTPUT_EXISTS');
    const clone='bonni_safety_'+hash(plan.opId+':'+target.key).slice(0,32);
    await makePrivateDatabase(plan,target,clone,'snapshot',target.database);
    await verifyObjectSecurity(clone,target.captureSecurity?{...target,security:target.captureSecurity}:target);
    await fs.mkdir(path.dirname(outputPath),{recursive:true,mode:0o700});
    const temporary=await fs.mkdtemp(path.join(path.dirname(outputPath),'.snapshot-'));
    try{
      const dump=path.join(temporary,'database.dump');await fs.writeFile(dump,'',{mode:0o600,flag:'wx'});
      await runTool(options.tools.pgDump,['--format=custom','--no-owner','--no-privileges','--file',dump],environment(clone));
      await runTool(options.tools.pgRestore,['--list',dump],environment(maintenance.database));
      const handle=await fs.open(dump,'r');try{await handle.sync();}finally{await handle.close();}
      const receipt={schema:'bonni.postgres-snapshot/v1',opId:plan.opId,planHash:plan.planHash,key:target.key,outputPath,
        clusterId:target.clusterId,originalOid:target.originalOid,dumpSha256:await fileHash(dump),sizeBytes:(await fs.stat(dump)).size};
      await fs.link(dump,outputPath);await fs.unlink(dump);
      const receiptTemp=path.join(temporary,'receipt.json');await fs.writeFile(receiptTemp,canonical(receipt)+'\n',{mode:0o600,flag:'wx'});
      const saved=await fs.open(receiptTemp,'r');try{await saved.sync();}finally{await saved.close();}
      await fs.link(receiptTemp,receiptPath);await fs.unlink(receiptTemp);
      const parent=await fs.open(path.dirname(outputPath),'r');try{await parent.sync();}finally{await parent.close();}
      await checkpoint({phase:'snapshot-created',...receipt});return receipt;
    }finally{
      await fs.rm(temporary,{recursive:true,force:true});
      const current=await databaseRecord(lease.client,clone);
      if(current?.marker===marker(plan,target,'snapshot')){
        await lease.client.query(`ALTER DATABASE ${q(clone)} ALLOW_CONNECTIONS false`);
        await lease.client.query(`DROP DATABASE ${q(clone)} WITH (FORCE)`);
      }
    }
  }
  async function verifySnapshots(plan,receipts){
    // A sealed backup remains valid after its original sources resumed normal
    // writes. Verification must never re-fence or recapture those sources.
    await assertOriginalBindings(plan,false);
    if(receipts.length!==plan.targets.length||plan.targets.some(target=>!receipts.some(receipt=>receipt.schema==='bonni.postgres-snapshot/v1'&&receipt.key===target.key&&receipt.opId===plan.opId&&receipt.planHash===plan.planHash&&receipt.originalOid===target.originalOid&&receipt.clusterId===target.clusterId&&HASH.test(receipt.dumpSha256))))fail('RESTORE_SNAPSHOT_SET_INCOMPLETE');
    for(const receipt of receipts){
      if(!path.isAbsolute(receipt.outputPath))fail('RESTORE_SNAPSHOT_RECEIPT_MISMATCH');
      const stat=await fs.lstat(receipt.outputPath);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==receipt.sizeBytes||await fileHash(receipt.outputPath)!==receipt.dumpSha256
        ||!equal(JSON.parse(await fs.readFile(receipt.outputPath+'.receipt.json','utf8')),receipt))fail('RESTORE_SNAPSHOT_RECEIPT_MISMATCH');
      await runTool(options.tools.pgRestore,['--list',receipt.outputPath],environment(maintenance.database));
    }
    return{verified:true,planHash:plan.planHash,opId:plan.opId,targets:receipts};
  }
  async function releaseOriginalConnections(plan){
    // Idempotent release is essential when a multi-cluster backup loses its
    // external checkpoint after releasing only the first cluster.
    await assertOriginalBindings(plan,false);await lease.client.query('BEGIN');
    try{for(const target of plan.targets)await lease.client.query(`ALTER DATABASE ${q(target.database)} ALLOW_CONNECTIONS true`);await lease.client.query('COMMIT');}
    catch(error){await lease.client.query('ROLLBACK');throw error;}
  }
  return { inspect, acquire, publicationState, fence, stage, publish, verify, verifyPublication,releaseState,releasePublished,snapshot, verifySnapshots, releaseOriginalConnections };
}
export function createPostgresRestoreDriver(options){const {verifySnapshots,releaseOriginalConnections,...driver}=createDriver(options);return driver;}
export function createPostgresBackupDriver(options){
  const driver=createDriver(options,true);
  const plan=value=>({...value,planHash:value.profileHash,manifestHash:value.profileHash});
  return{inspect:driver.inspect,acquire:value=>driver.acquire(plan(value)),fence:value=>driver.fence(plan(value)),
    snapshot:(value,target,output)=>driver.snapshot(plan(value),target,output),verify:(value,receipts)=>driver.verifySnapshots(plan(value),receipts),
    releaseOriginalConnections:value=>driver.releaseOriginalConnections(plan(value))};
}
