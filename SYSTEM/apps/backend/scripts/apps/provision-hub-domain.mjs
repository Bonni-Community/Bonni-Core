import {randomBytes} from 'node:crypto';
import pg from 'pg';

const fail=code=>{throw Object.assign(new Error(code),{code});};
const owner='hub_owner',runtime='hub_user',domain='hub';
const quote=value=>'"'+value.replaceAll('"','""')+'"';
const literal=value=>"'"+value.replaceAll("'","''")+"'";
const parse=value=>{try {const url=new URL(value);if(!['postgres:','postgresql:'].includes(url.protocol))fail('APP_DATABASE_MAINTENANCE_TARGET_INVALID');return url;}catch{fail('APP_DATABASE_MAINTENANCE_TARGET_INVALID');}};
const sameCluster=(a,b)=>a.hostname===b.hostname&&(a.port||'5432')===(b.port||'5432');

/** Fixed Core policy; no role/schema/SQL selected by a package or HTTP request. */
export function hubDomainPlan({maintenanceDatabaseUrl,targets,connections}) {
  const admin=parse(maintenanceDatabaseUrl);
  if(!admin.username||!admin.password||!/^\/[a-z][a-z0-9_]{0,43}$/u.test(admin.pathname))fail('APP_DATABASE_MAINTENANCE_TARGET_INVALID');
  if(!targets?.normal||!targets?.redundant)fail('APP_DATABASE_ROUTING_REQUIRED');
  const selected={};
  for(const target of ['normal','redundant']) {
    const base=parse(targets[target]);
    const database=admin.pathname+(target==='redundant'?'_redundant':'');
    if(!sameCluster(admin,base)||base.pathname!==database)fail('APP_DATABASE_MAINTENANCE_TARGET_INVALID');
    const privileged=new URL(admin);privileged.pathname=database;privileged.search='';
    selected[target]={base,maintenanceUrl:privileged.href};
  }
  const existing=connections?.hub;
  if(existing&&(!existing.normal||!existing.redundant))fail('APP_DATABASE_EXISTING_ROUTING_INCOMPLETE');
  const password=existing?null:randomBytes(36).toString('base64url');
  const routes={...existing};
  for(const target of ['normal','redundant']) {
    let url;
    if(existing) {
      url=parse(existing[target]);
      if(!sameCluster(admin,url)||url.pathname!==selected[target].base.pathname||url.searchParams.get('schema')!==domain
        ||decodeURIComponent(url.username)!==runtime||!url.password)fail('APP_DATABASE_EXISTING_ROUTING_CONFLICT');
    } else {
      url=new URL(selected[target].base);url.username=runtime;url.password=password;url.search='';url.searchParams.set('schema',domain);
      routes[target]=url.href;
    }
    selected[target].runtimeUrl=url.href;
  }
  if(decodeURIComponent(parse(routes.normal).password)!==decodeURIComponent(parse(routes.redundant).password))fail('APP_DATABASE_EXISTING_ROUTING_CONFLICT');
  return {existing:Boolean(existing),routes,targets:selected};
}

/** Called only after normal signature/compatibility/backup checks, by the
 * operator's one-shot installer. Credentials never become Core runtime grants.
 * Persist the new encrypted routing before creating roles, so an interrupted
 * first setup retries with the same credential instead of rotating a role.
 */
export async function provisionHubDomain({maintenanceDatabaseUrl,targets,connections,persistConnections,prepareSchema,installMirror,
  createClient=url=>new pg.Client({connectionString:url,connectionTimeoutMillis:15000})}) {
  const plan=hubDomainPlan({maintenanceDatabaseUrl,targets,connections});
  const cluster=createClient(plan.targets.normal.maintenanceUrl);
  await cluster.connect();
  let locked=false;
  try {
    await cluster.query('SELECT pg_advisory_lock($1)',[8410241104]);locked=true;
    const roles=await cluster.query('SELECT rolname,rolsuper,rolcreatedb,rolcreaterole,rolinherit,rolcanlogin FROM pg_roles WHERE rolname=ANY($1::text[])',[[owner,runtime]]);
    for(const role of roles.rows) {
      if(role.rolsuper||role.rolcreatedb||role.rolcreaterole||role.rolinherit||role.rolcanlogin!==(role.rolname===runtime))fail('APP_DATABASE_HUB_ROLE_MISMATCH');
    }
    if(roles.rows.some(role=>role.rolname===runtime)) {
      const membership=await cluster.query('SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=$1 LIMIT 1',[runtime]);
      if(membership.rows.length)fail('APP_DATABASE_HUB_ROLE_MISMATCH');
    }
    if(!plan.existing) {
      if(roles.rows.length)fail('APP_DATABASE_ROUTING_MIGRATION_REQUIRED');
      // Never silently adopt an old/partially managed schema as an empty app.
      for(const target of Object.values(plan.targets)) {
        const client=createClient(target.maintenanceUrl);await client.connect();
        try {const present=await client.query('SELECT 1 FROM pg_namespace WHERE nspname=$1',[domain]);if(present.rows.length)fail('APP_DATABASE_MIGRATION_REQUIRED');}
        finally {await client.end();}
      }
      await persistConnections({...connections,hub:plan.routes});
    }
    if(!roles.rows.some(role=>role.rolname===owner))await cluster.query(`CREATE ROLE ${quote(owner)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    if(!roles.rows.some(role=>role.rolname===runtime))await cluster.query(`CREATE ROLE ${quote(runtime)} LOGIN PASSWORD ${literal(decodeURIComponent(parse(plan.routes.normal).password))} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
    const current=await cluster.query('SELECT current_user AS role');
    const administrator=current.rows[0]?.role;
    if(typeof administrator!=='string'||!administrator)fail('APP_DATABASE_MAINTENANCE_TARGET_INVALID');
    await cluster.query(`GRANT ${quote(owner)} TO ${quote(administrator)}`);
  } finally {
    if(locked)await cluster.query('SELECT pg_advisory_unlock($1)',[8410241104]).catch(()=>{});
    await cluster.end();
  }
  for(const target of Object.values(plan.targets)) {
    const client=createClient(target.maintenanceUrl);await client.connect();
    try {
      const namespace=await client.query('SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname=$1',[domain]);
      if(namespace.rows.length&&namespace.rows[0].owner!==owner)fail('APP_DATABASE_HUB_ROLE_MISMATCH');
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${quote(domain)} AUTHORIZATION ${quote(owner)}`);
      await client.query(`REVOKE ALL ON SCHEMA ${quote(domain)} FROM PUBLIC`);
      const database=decodeURIComponent(parse(target.maintenanceUrl).pathname.slice(1));
      await client.query(`GRANT CONNECT ON DATABASE ${quote(database)} TO ${quote(runtime)}`);
      await client.query(`GRANT USAGE ON SCHEMA ${quote(domain)} TO ${quote(runtime)}`);
      await client.query(`ALTER ROLE ${quote(runtime)} IN DATABASE ${quote(database)} SET search_path TO ${quote(domain)}`);
      await prepareSchema(client);
      await installMirror(client,domain,owner,runtime);
      const privileges=await client.query("SELECT has_schema_privilege($1,$2,'CREATE') AS can_create,has_schema_privilege($1,'core','USAGE') AS core_access",[runtime,domain]);
      if(privileges.rows.length!==1||privileges.rows[0].can_create||privileges.rows[0].core_access)fail('APP_DATABASE_DOMAIN_ISOLATION_REQUIRED');
    } finally {await client.end();}
    // Verify the exact preserved/generated runtime credential before declaring
    // the provisioned route usable. Never repair it by changing a password.
    const runtimeClient=createClient(target.runtimeUrl);await runtimeClient.connect();
    try {await runtimeClient.query('SELECT 1');}finally{await runtimeClient.end();}
  }
  return {domain,createdRouting:!plan.existing,targets:['normal','redundant']};
}
