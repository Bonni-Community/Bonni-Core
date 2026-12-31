import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import type {Client} from 'pg';

/** Test-only scalar DDL from the actual current models, not a second fake auth
 * shape. Full Core/bootstrap acceptance supplies its ordinary FK/Account set. */
export async function installRestoreAuthenticationModels(client:Pick<Client,'query'>,tokenHash='a'.repeat(64),endedTokenHash='b'.repeat(64)){
 const sessionSource=await readFile(new URL('../../apps/backend/prisma/domains/system/identity/session.prisma',import.meta.url),'utf8');
 const mfaSource=await readFile(new URL('../../apps/backend/prisma/domains/system/identity/two-factor.prisma',import.meta.url),'utf8');
 const quoted=(name:string)=>'"'+name.replaceAll('"','""')+'"';
 const enums=['SecurityTwoFactorMethod','SecurityTwoFactorChallengePurpose','SecurityTwoFactorChallengeStatus'];
 for(const name of enums){const body=new RegExp('enum '+name+'\\s*\\{([^}]+)\\}').exec(mfaSource)?.[1];assert.ok(body);const values=body.split(/\s+/).filter(Boolean);assert.ok(values.every(value=>/^[A-Z_]+$/.test(value)));await client.query('CREATE TYPE core.'+quoted(name)+" AS ENUM ("+values.map(value=>"'"+value+"'").join(',')+')');await client.query('ALTER TYPE core.'+quoted(name)+' OWNER TO core_owner');}
 for(const [name,source]of [['Session',sessionSource],['RevokedToken',sessionSource],['SecurityTwoFactorChallenge',mfaSource]] as const){
  const body=new RegExp('model '+name+'\\s*\\{([^}]+)\\}').exec(source)?.[1];assert.ok(body);const columns:string[]=[];
  for(const raw of body.split('\n')){const line=raw.trim();if(!line||line.startsWith('@@')||line.startsWith('//'))continue;const field=/^([A-Za-z][A-Za-z0-9]*)\s+([A-Za-z][A-Za-z0-9]*)(\?)?\s*(.*)$/.exec(line);assert.ok(field,'unexpected actual model field');const [,column,type,optional,rest]=field;
   if(type==='Account'||type==='SecurityTwoFactorCredential')continue;
   const types:Record<string,string>={String:'TEXT',Int:'INTEGER',DateTime:'TIMESTAMP(3)',Json:'JSONB'};
   const sql=types[type!]||(enums.includes(type!)?'core.'+quoted(type!):null);assert.ok(sql,'unsupported actual model field');columns.push(quoted(column!)+' '+sql+(optional?'':' NOT NULL')+(rest!.includes('@id')?' PRIMARY KEY':''));
  }
  await client.query('CREATE TABLE core.'+quoted(name)+' ('+columns.join(',')+')');await client.query('ALTER TABLE core.'+quoted(name)+' OWNER TO core_owner');await client.query('GRANT SELECT,INSERT,UPDATE,DELETE ON core.'+quoted(name)+' TO core_user');
 }
 await client.query('INSERT INTO core."Session"(id,"accountId","tokenHash","credentialRevision","mfaVerifiedAt","mfaProviderId","mfaMethod","startedAt","endedAt") VALUES($1,$2,$3,1,$4,\'local\',\'TOTP\',$4,NULL),($5,$2,$6,1,$4,\'local\',\'TOTP\',$4,$4)',['restore-active-session','restore-account',tokenHash,new Date('2026-01-01T00:00:00.000Z'),'restore-ended-session',endedTokenHash]);
 await client.query('INSERT INTO core."RevokedToken"(id,"tokenHash",reason,"revokedAt") VALUES($1,$2,$3,$4)',['restore-revoked-token',endedTokenHash,'existing-logout',new Date('2026-01-01T00:00:00.000Z')]);
 for(const [id,purpose,status]of [['restore-pending-login','LOGIN','PENDING'],['restore-verified-login','LOGIN','VERIFIED'],['restore-nonlogin','SECURITY_SETTINGS','PENDING']])await client.query('INSERT INTO core."SecurityTwoFactorChallenge"(id,"accountId",purpose,method,status,attempts,"maxAttempts","providerId","credentialRevision","expiresAt","verifiedAt","createdAt","updatedAt") VALUES($1,$2,$3,\'TOTP\',$4,0,8,\'local\',1,$5,$6,$7,$7)',[id,'restore-account',purpose,status,new Date('2030-01-01T00:00:00.000Z'),status==='VERIFIED'?new Date('2026-01-01T00:00:00.000Z'):null,new Date('2026-01-01T00:00:00.000Z')]);
}
