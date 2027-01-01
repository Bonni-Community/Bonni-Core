import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createIdentityService,IdentityError,normalizeIdentityCode} from '../dist/platform/security/identities/service.js';
import {createModuleIdentityRuntime} from '../dist/platform/security/identities/module-runtime.js';
import {validateIdentitiesManifest} from '../dist/platform/security/identities/manifest.js';

const admin={accountId:'operator-admin',roles:['SYSTEM_ADMIN'],permissions:['auth.users.write']};
const key='identity-tests-private-key-32-characters';
const modules=['app.hocketapp','app.stueberlapp','app.kontorapp','app.worksapp'];
const op=moduleKey=>({accountId:'operator-'+moduleKey,roles:[`access:app:${moduleKey.replaceAll('.','-')}:manager`],permissions:[`module.${moduleKey.replaceAll('.','-')}.manager`]});
function fixture(extra={}) {
 let state={persons:new Map([['person-existing',{id:'person-existing',displayName:'Vorhandene Person',member:{id:'member-existing',status:'MEMBER'}}]]),codes:new Map(),audits:[]},serial=0,now=new Date('2026-12-08T12:00:00Z'),tail=Promise.resolve();
 const config={beforeUpdate:null,beforeAudit:null,auditError:false};
 const matches=(row,where={})=>Object.entries(where).every(([field,value])=>field==='OR'?value.some(v=>matches(row,v)):value&&typeof value==='object'&&'gt'in value?row[field]>value.gt:row[field]===value);
 const make=()=>{
  const api={
   person:{
    async findUnique({where}){return structuredClone(state.persons.get(where.id)||null)},
    async findMany({where={},take=51}){return [...state.persons.values()].filter(p=>(!where.id||p.id>where.id.gt)&&(!where.displayName||p.displayName.toLowerCase().includes(where.displayName.contains.toLowerCase()))).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,take).map(p=>structuredClone(p))},
    async create({data}){const person={id:data.id||'person-'+ ++serial,displayName:data.displayName,member:null};state.persons.set(person.id,person);return structuredClone(person)},
   },
   securityIdentityCode:{
    async findMany({where}){return [...state.codes.values()].filter(p=>matches(p,where)).map(({codeHash,...row})=>structuredClone(row))},
    async count({where}){return [...state.codes.values()].filter(p=>matches(p,where)).length},
    async create({data}){const row={id:data.id||'credential-'+ ++serial,createdAt:new Date(now),revokedAt:null,lastUsedAt:null,...data};state.codes.set(row.id,row);const {codeHash,...result}=row;return structuredClone(result)},
    async findFirst({where}){return structuredClone([...state.codes.values()].find(p=>matches(p,where))||null)},
    async findUnique({where}){const row=[...state.codes.values()].find(p=>matches(p,where));return row?structuredClone({...row,person:state.persons.get(row.personId)}):null},
    async update({where,data}){Object.assign(state.codes.get(where.id),data);return structuredClone(state.codes.get(where.id))},
    async updateMany({where,data}){config.beforeUpdate?.(state,where);let count=0;for(const row of state.codes.values())if(matches(row,where)){Object.assign(row,data);count++}return{count}},
   },
   auditLog:{async create({data}){if(config.auditError)throw Error('audit unavailable');config.beforeAudit?.(data);state.audits.push(structuredClone(data));return data}},
  };return api;
 };
 const db={...make(),async $transaction(work){const prior=tail;let unlock;tail=new Promise(resolve=>unlock=resolve);await prior;const snapshot=structuredClone(state);try{return await work(make())}catch(e){state=snapshot;throw e}finally{unlock()}}};
 const service=createIdentityService(db,key,{now:()=>new Date(now),...extra});
 return{service,db,config,state:()=>state,advance:ms=>{now=new Date(now.getTime()+ms)}};
}
const reject=(work,code)=>assert.rejects(work,error=>error.code===code);
const issue=async f=>f.service.issueCode('person-existing',{label:'Personenausweis'},admin);

test('new identity is an existing Person record with no account, membership or exclusive guest/employee type',async()=>{
 const f=fixture();const p=await f.service.createPerson({displayName:'Gast 42'},admin);
 assert.equal(p.identityId,p.personId);assert.equal(p.memberId,null);assert.equal(p.memberStatus,null);
 assert.deepEqual(Object.keys(f.state().persons.get(p.identityId)).sort(),['displayName','id','member']);
 await reject(f.service.createPerson({displayName:'X',roles:['ADMIN']},admin),'IDENTITY_INPUT_INVALID');
});
test('one QR identifies the very same existing person in all four apps, repeatedly',async()=>{
 const f=fixture(),created=await issue(f);const results=[];
 for(const moduleKey of modules){const actor=op(moduleKey);const port=createModuleIdentityRuntime(moduleKey,['manager'],f.service,{requireProfiles:()=>actor});for(let i=0;i<2;i++)results.push(await port.identify(created.code));assert.deepEqual(await port.get('person-existing'),{identityId:'person-existing',personId:'person-existing',displayName:'Vorhandene Person',memberId:'member-existing',memberStatus:'MEMBER'});}
 assert.ok(results.every(p=>p.identityId==='person-existing'&&p.personId==='person-existing'&&p.memberId==='member-existing'&&p.identificationOnly===true));
 assert.ok(results.every(p=>!('accountId'in p)&&!('roles'in p)&&!('permissions'in p)));
 assert.equal(f.state().codes.size,1);assert.equal(f.state().persons.size,1);assert.equal(f.state().audits.filter(x=>x.event==='IDENTITY_CODE_IDENTIFIED').length,8);
});
test('QR has no name or person ID; only HMAC is stored, including in audit and registry responses',async()=>{
 const f=fixture(),created=await issue(f);assert.match(created.code,/^BONNI:IDENTITY:v1:[A-Za-z0-9_-]{43}$/);
 assert.ok(created.qrCodeDataUrl.startsWith('data:image/png;base64,iVBOR'));
 assert.ok(!created.code.includes('person-existing'));assert.ok(!JSON.stringify([...f.state().codes.values()]).includes(created.code));assert.ok(!JSON.stringify(f.state().audits).includes(created.code));
 const listed=await f.service.listCodes('person-existing',admin);assert.equal(listed.length,1);assert.ok(!('codeHash'in listed[0]));assert.ok(!('code'in listed[0]));
});
test('NFC and QR resolve to the same person without creating a duplicate identity',async()=>{
 const seen=[],f=fixture({nfc:{async identify(code,actor,moduleKey,profiles){seen.push({code,actor,moduleKey,profiles});return{personId:'person-existing'}}}}),created=await issue(f),actor=op(modules[1]);
 const port=createModuleIdentityRuntime(modules[1],['manager'],f.service,{requireProfiles:()=>actor});
 assert.equal((await port.identify('BONNI:NFC:1234ABCD')).identityId,(await port.identify(created.code)).identityId);assert.equal(seen[0].moduleKey,modules[1]);assert.deepEqual(seen[0].profiles,['manager']);
 await reject(port.identify('https://unrelated.example/'),'IDENTITY_CODE_INVALID');
});
test('expiry disables medium while the persistent identity reference remains available',async()=>{
 const f=fixture(),created=await f.service.issueCode('person-existing',{label:'Zeitlich begrenzt',expiresAt:'2026-12-08T12:01:00Z'},admin);
 assert.equal((await f.service.identify(created.code,admin)).identityId,'person-existing');f.advance(60000);
 await reject(f.service.identify(created.code,admin),'IDENTITY_CODE_UNAVAILABLE');assert.equal((await f.service.get('person-existing',admin)).identityId,'person-existing');
});
test('revocation disables only that medium and leaves person and other QR unchanged',async()=>{
 const f=fixture(),first=await issue(f),second=await issue(f);await f.service.revokeCode('person-existing',first.credential.id,admin);
 await reject(f.service.identify(first.code,admin),'IDENTITY_CODE_UNAVAILABLE');assert.equal((await f.service.identify(second.code,admin)).identityId,'person-existing');assert.equal(f.state().persons.size,1);
 assert.deepEqual(await f.service.revokeCode('person-existing',first.credential.id,admin),{revoked:true});
});
test('revoking another identity credential is refused',async()=>{
 const f=fixture(),created=await issue(f),other=await f.service.createPerson({displayName:'Andere Person'},admin);
 await reject(f.service.revokeCode(other.identityId,created.credential.id,admin),'IDENTITY_CODE_NOT_FOUND');assert.equal((await f.service.identify(created.code,admin)).identityId,'person-existing');
});
test('creation and personal code management require Core user-management authority',async()=>{
 const f=fixture(),actor=op(modules[0]);await reject(f.service.createPerson({displayName:'Unzulässig'},actor),'IDENTITY_FORBIDDEN');
 await reject(f.service.issueCode('person-existing',{label:'Ausweis'},actor),'IDENTITY_FORBIDDEN');await reject(f.service.listCodes('person-existing',actor),'IDENTITY_FORBIDDEN');await reject(f.service.get('person-existing',actor),'IDENTITY_FORBIDDEN');
});
test('app identity port requires the installed app exact profile; global admin does not imply module access',async()=>{
 const f=fixture(),created=await issue(f);await reject(f.service.identify(created.code,admin,{moduleKey:modules[0],profiles:['manager']}),'IDENTITY_FORBIDDEN');
 await reject(f.service.identify(created.code,op(modules[1]),{moduleKey:modules[0],profiles:['manager']}),'IDENTITY_FORBIDDEN');
 const port=createModuleIdentityRuntime(modules[0],['manager'],f.service,{requireProfiles:()=>{throw new IdentityError('IDENTITY_UNAUTHENTICATED',401)}});
 await reject(port.identify(created.code,admin),'IDENTITY_UNAUTHENTICATED');assert.equal(f.state().codes.values().next().value.lastUsedAt,null);
});
test('identity port rechecks operator per invocation and has no create/list/revoke or raw database surface',async()=>{
 const f=fixture(),created=await issue(f);let actor=op(modules[0]);const port=createModuleIdentityRuntime(modules[0],['manager'],f.service,{requireProfiles:()=>actor});
 assert.deepEqual(Object.keys(port).sort(),['contractVersion','get','identify']);assert.ok(Object.isFrozen(port));await port.identify(created.code);actor=op(modules[2]);await reject(port.identify(created.code),'IDENTITY_FORBIDDEN');
});
test('a QR render or audit failure rolls back issuance and creates no hidden credential',async()=>{
 const f=fixture({qr:async()=>{throw Error('render unavailable')}});await assert.rejects(issue(f),/render unavailable/);assert.equal(f.state().codes.size,0);
 const a=fixture();a.config.auditError=true;await assert.rejects(issue(a),/audit unavailable/);assert.equal(a.state().codes.size,0);assert.equal(a.state().audits.length,0);
});
test('unknown, malformed and expired inputs do not identify a person',async()=>{
 const f=fixture();for(const code of [null,{},'BONNI:IDENTITY:v1:bad','A'.repeat(201)])await reject(f.service.identify(code,admin),'IDENTITY_CODE_INVALID');
 await reject(f.service.identify('BONNI:IDENTITY:v1:'+'A'.repeat(43),admin),'IDENTITY_CODE_UNAVAILABLE');
 for(const expiresAt of ['invalid','2020-01-01T00:00:00Z','2026-12-08T14:00'])await reject(f.service.issueCode('person-existing',{label:'Ausweis',expiresAt},admin),'IDENTITY_EXPIRY_INVALID');
 assert.throws(()=>normalizeIdentityCode(42),{code:'IDENTITY_CODE_INVALID'});
});
test('a revoked credential during final conditional update never returns an identity',async()=>{
 const f=fixture(),created=await issue(f);f.config.beforeUpdate=state=>{state.codes.get(created.credential.id).revokedAt=new Date()};
 await reject(f.service.identify(created.code,admin),'IDENTITY_CODE_UNAVAILABLE');assert.ok(!f.state().audits.some(a=>a.event==='IDENTITY_CODE_IDENTIFIED'));
});
test('identity under erasure cannot be issued or resolved',async()=>{
 let frozen=false;const f=fixture({assertPersonAvailable:async()=>{if(frozen)throw Object.assign(Error('frozen'),{code:'ERASURE_SUBJECT_FROZEN'})}}),created=await issue(f);frozen=true;
 await reject(f.service.identify(created.code,admin),'ERASURE_SUBJECT_FROZEN');await reject(issue(f),'ERASURE_SUBJECT_FROZEN');await reject(f.service.get('person-existing',admin),'ERASURE_SUBJECT_FROZEN');
});
test('bounded live-code count and read pagination hold for multiple requests',async()=>{
 const f=fixture({qr:async()=> 'test-image'});for(let i=0;i<10;i++)await issue(f);await reject(issue(f),'IDENTITY_CODE_LIMIT');
 await f.service.revokeCode('person-existing',[...f.state().codes.keys()][0],admin);await issue(f);assert.equal(f.state().codes.size,11);
 for(let i=0;i<55;i++)await f.service.createPerson({displayName:'Person '+i},admin);
 const first=await f.service.listPeople({},admin),second=await f.service.listPeople({after:first.nextCursor},admin);assert.equal(first.identities.length,50);assert.equal(second.identities.length,6);assert.ok(!first.identities.some(a=>second.identities.some(b=>b.identityId===a.identityId)));
});
test('identification rate limiter rejects excess lookups without consuming valid medium',async()=>{
 const f=fixture({qr:async()=> 'test-image'}),created=await issue(f);for(let i=0;i<120;i++)await f.service.identify(created.code,admin);await reject(f.service.identify(created.code,admin),'IDENTITY_TRY_LATER');f.advance(60001);assert.equal((await f.service.identify(created.code,admin)).identityId,'person-existing');
});
test('manifest accepts four app consumers and rejects wildcard, undeclared and technical profiles',()=>{
 for(const moduleKey of modules)assert.deepEqual(validateIdentitiesManifest({key:moduleKey,dependsOn:['core.identities'],metadata:{identitiesAccessProfiles:['manager'],accessProfiles:[{key:'manager',usage:'local'}]}}),[]);
 assert.ok(validateIdentitiesManifest({dependsOn:['core.identities'],metadata:{}}).length);
 for(const profile of ['*','unknown','network'])assert.ok(validateIdentitiesManifest({dependsOn:['core.identities'],metadata:{identitiesAccessProfiles:[profile],accessProfiles:[{key:'manager',usage:'local'},{key:'network',usage:'technical'}]}}).length);
 assert.ok(validateIdentitiesManifest({dependsOn:[],metadata:{identitiesAccessProfiles:['manager']}}).length);
 assert.deepEqual(validateIdentitiesManifest({dependsOn:[]}),[]);
});

test('changing membership or display name preserves the same identity and QR',async()=>{
 const f=fixture(),created=await issue(f);f.state().persons.get('person-existing').displayName='Neuer Anzeigename';f.state().persons.get('person-existing').member.status='FORMER_MEMBER';
 const result=await f.service.identify(created.code,admin);assert.equal(result.identityId,'person-existing');assert.equal(result.displayName,'Neuer Anzeigename');assert.equal(result.memberStatus,'FORMER_MEMBER');assert.equal(f.state().persons.size,1);
});
test('module recognition runs inside the existing Core erasure write barrier',async()=>{
 const f=fixture(),created=await issue(f),actor=op(modules[0]);let locked=false,count=0;
 const port=createModuleIdentityRuntime(modules[0],['manager'],{identify:async(...args)=>{assert.equal(locked,true);return f.service.identify(...args)},get:f.service.get},{requireProfiles:()=>actor},async work=>{count++;locked=true;try{return await work()}finally{locked=false}});
 await port.identify(created.code);assert.equal(count,1);assert.equal(locked,false);
});

test('existing QR can be displayed again with exactly the same payload and no new credential',async()=>{
 const f=fixture(),created=await issue(f),displayed=await f.service.displayCode('person-existing',created.credential.id,admin);
 assert.equal(displayed.code,created.code);assert.equal(displayed.qrCodeDataUrl,created.qrCodeDataUrl);assert.equal(f.state().codes.size,1);assert.ok(!('codeHash'in displayed.credential));
 await f.service.revokeCode('person-existing',created.credential.id,admin);await reject(f.service.displayCode('person-existing',created.credential.id,admin),'IDENTITY_CODE_UNAVAILABLE');
});
test('an ambiguous creation response can be retried without creating a second identity',async()=>{
 const f=fixture(),operation='7ad1a96b-4e75-4235-ad00-4ac777244cc4';
 const first=await f.service.createPerson({displayName:'Neue Identität'},admin,operation),second=await f.service.createPerson({displayName:'Neue Identität'},admin,operation);
 assert.equal(first.identityId,second.identityId);assert.equal(f.state().persons.size,2);assert.equal(f.state().audits.filter(x=>x.event==='IDENTITY_CREATED').length,1);
 await reject(f.service.createPerson({displayName:'Anderer Inhalt'},admin,operation),'IDENTITY_REQUEST_CHANGED');assert.equal(f.state().persons.size,2);
});

test('identity expiry rejects impossible calendar dates instead of moving them into the next month',async()=>{
 const f=fixture({qr:async()=> 'test-image'});
 for(const value of ['2027-02-29T12:00:00Z','2100-02-29T12:00:00+01:00','2027-04-31T12:00:00Z'])await reject(f.service.issueCode('person-existing',{label:'Ungültig',expiresAt:value},admin),'IDENTITY_EXPIRY_INVALID');
 assert.equal(f.state().codes.size,0);
});
test('identity expiry accepts leap days and explicit offsets without changing the instant',async()=>{
 const f=fixture({qr:async()=> 'test-image'});
 for(const value of ['2028-02-29T23:30:00+02:00','2400-02-29T12:00:00Z']){
  const result=await f.service.issueCode('person-existing',{label:'Gültig',expiresAt:value},admin);assert.equal(result.credential.expiresAt.toISOString(),new Date(value).toISOString());
 }
});
test('unified identity recognition preserves the NFC reader supported prefix casing',async()=>{
 const calls=[],f=fixture({nfc:{async identify(code){calls.push(code);return{personId:'person-existing'}}}});
 assert.equal((await f.service.identify('bonni:nfc:1234abcd',admin)).identityId,'person-existing');assert.equal(calls[0],'bonni:nfc:1234abcd');
});


test('QR that expires during the erasure check is never accepted using the stale start time',async()=>{
 let delayed=false;
 const f=fixture({assertPersonAvailable:async()=>{if(delayed)f.advance(60000)}});
 const created=await f.service.issueCode('person-existing',{label:'Kurz gültig',expiresAt:'2026-12-08T12:01:00Z'},admin);
 delayed=true;
 await reject(f.service.identify(created.code,admin),'IDENTITY_CODE_UNAVAILABLE');
 assert.ok(!f.state().audits.some(a=>a.event==='IDENTITY_CODE_IDENTIFIED'));
 assert.equal(f.state().codes.get(created.credential.id).lastUsedAt,null);
});
test('QR redisplay does not return a medium which expired while rendering',async()=>{
 let rendering=false;
 const f=fixture({qr:async()=>{if(rendering)f.advance(60000);return 'test-image'}});
 const created=await f.service.issueCode('person-existing',{label:'Kurz gültig',expiresAt:'2026-12-08T12:01:00Z'},admin);
 rendering=true;
 await reject(f.service.displayCode('person-existing',created.credential.id,admin),'IDENTITY_CODE_UNAVAILABLE');
 assert.ok(!f.state().audits.some(a=>a.event==='IDENTITY_CODE_DISPLAYED'));
});

for(const mode of ['identify','display'])test(`QR expiry during ${mode} audit rolls back both successful use and its audit`,async()=>{
 const f=fixture({qr:async()=> 'test-image'});
 const created=await f.service.issueCode('person-existing',{label:'Kurz gültig',expiresAt:'2026-12-08T12:01:00Z'},admin);
 const event=mode==='identify'?'IDENTITY_CODE_IDENTIFIED':'IDENTITY_CODE_DISPLAYED';
 f.config.beforeAudit=data=>{if(data.event===event)f.advance(60000)};
 await reject(mode==='identify'?f.service.identify(created.code,admin):f.service.displayCode('person-existing',created.credential.id,admin),'IDENTITY_CODE_UNAVAILABLE');
 assert.ok(!f.state().audits.some(a=>a.event===event));
 assert.equal(f.state().codes.get(created.credential.id).lastUsedAt,null);
});


test('persistent serialization conflicts stop after bounded retries without creating a Person',async()=>{
 const f=fixture();let calls=0;
 f.db.$transaction=async()=>{calls++;throw Object.assign(Error('conflict'),{code:'P2034'})};
 await assert.rejects(f.service.createPerson({displayName:'Nicht angelegt'},admin),{code:'IDENTITY_TRY_LATER',statusCode:429});
 assert.equal(calls,4);assert.equal(f.state().persons.size,1);assert.equal(f.state().audits.length,0);
});
test('non-conflict database errors are returned immediately instead of repeated',async()=>{
 const f=fixture();let calls=0;const failure=Object.assign(Error('constraint failed'),{code:'P2003'});
 f.db.$transaction=async()=>{calls++;throw failure};
 await assert.rejects(f.service.createPerson({displayName:'Nicht angelegt'},admin),error=>error===failure);
 assert.equal(calls,1);assert.equal(f.state().persons.size,1);
});
test('a QR which expires while retrying is not issued and leaves no hidden medium',async()=>{
 const f=fixture({qr:async()=> 'test-image'}),original=f.db.$transaction.bind(f.db);let first=true;
 f.db.$transaction=async(...args)=>{if(first){first=false;f.advance(60000);throw Object.assign(Error('conflict'),{code:'P2034'})}return original(...args)};
 await reject(f.service.issueCode('person-existing',{label:'Kurz gültig',expiresAt:'2026-12-08T12:01:00Z'},admin),'IDENTITY_EXPIRY_INVALID');
 assert.equal(f.state().codes.size,0);assert.ok(!f.state().audits.some(a=>a.event==='IDENTITY_CODE_ISSUED'));
});
test('QR expiry during issuance audit rolls back the credential and its success audit',async()=>{
 const f=fixture({qr:async()=> 'test-image'});
 f.config.beforeAudit=data=>{if(data.event==='IDENTITY_CODE_ISSUED')f.advance(60000)};
 await reject(f.service.issueCode('person-existing',{label:'Kurz gültig',expiresAt:'2026-12-08T12:01:00Z'},admin),'IDENTITY_EXPIRY_INVALID');
 assert.equal(f.state().codes.size,0);assert.equal(f.state().audits.length,0);
});
test('the issuance limit counts live media after rendering instead of using an old timestamp',async()=>{
 let slow=false;const f=fixture({qr:async()=>{if(slow)f.advance(60000);return 'test-image'}});
 for(let i=0;i<10;i++)await f.service.issueCode('person-existing',{label:'Kurz gültig',expiresAt:'2026-12-08T12:01:00Z'},admin);
 slow=true;
 const result=await f.service.issueCode('person-existing',{label:'Neues Medium'},admin);
 assert.equal(result.credential.label,'Neues Medium');assert.equal(f.state().codes.size,11);
});
test('a unique-key collision retry reuses an idempotent creation without a second Person or audit',async()=>{
 const f=fixture(),operation='8b6a51ae-d6ca-465c-9a7f-d3e770c097cd';
 const created=await f.service.createPerson({displayName:'Eine Person'},admin,operation),original=f.db.$transaction.bind(f.db);let first=true;
 f.db.$transaction=async(...args)=>{if(first){first=false;throw Object.assign(Error('creation collision'),{code:'P2002'})}return original(...args)};
 assert.equal((await f.service.createPerson({displayName:'Eine Person'},admin,operation)).identityId,created.identityId);
 assert.equal(f.state().persons.size,2);assert.equal(f.state().audits.filter(x=>x.event==='IDENTITY_CREATED').length,1);
});
