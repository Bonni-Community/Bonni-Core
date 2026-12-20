import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createCloudRepository} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-repository.js';
import {createCloudConnectionService} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-service.js';
import {createCloudProviderConfig} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-config.js';
import type {CloudTransport} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-contracts.js';
import type {CloudOAuth} from '../apps/backend/dist/system/routes/explorer/cloud/cloud-oauth.js';
export const ALICE='cm5xq8vea000010p9h86hf001',BOB='cm5xq8vea000010p9h86hf002';
export const INPUT={name:'Meine Cloud',provider:'google',folder:'',readOnly:false};
export const ACCESS='synthetic-access-token-never-production',REFRESH='synthetic-refresh-token-never-production';
export function cloudFixture(t:{after:(fn:()=>void)=>void}){
 const old=process.env.MODULE_PRIVATE_DATA_SECRET;process.env.MODULE_PRIVATE_DATA_SECRET='fixture-only-long-module-secret-for-tests-79Ge$Kq21!';
 t.after(()=>{if(old===undefined)delete process.env.MODULE_PRIVATE_DATA_SECRET;else process.env.MODULE_PRIVATE_DATA_SECRET=old;});
 const rows=new Map<string,any>(),accounts=new Map([ALICE,BOB].map(id=>[id,{id,isActive:true,type:'MEMBER',personId:`person-${id}`}])) ;
 let failure=false,conflicts=0,transactions=0,queue=Promise.resolve();
 const match=(key:string,value:any,where:any):boolean=>where.OR?where.OR.some((part:any)=>match(key,value,part)):
  (typeof where.key==='string'?key===where.key:key.startsWith(where.key.startsWith))&&(!where.value||value?.revision===where.value.equals);
 const settings=(map:Map<string,any>)=>({
  async findUnique({where}:any){return map.has(where.key)?{value:structuredClone(map.get(where.key))}:null;},
  async findMany({where}:any){return [...map].filter(([key,value])=>match(key,value,where)).map(([key,value])=>({key,value:structuredClone(value)}));},
  async count({where}:any){return [...map].filter(([key,value])=>match(key,value,where)).length;},
  async create({data}:any){if(failure)throw new Error('private storage detail');if(map.has(data.key))throw {code:'P2002'};map.set(data.key,structuredClone(data.value));},
  async updateMany({where,data}:any){if(failure)throw new Error('private storage detail');const found=[...map].filter(([key,value])=>match(key,value,where));for(const[key]of found)map.set(key,structuredClone(data.value));return {count:found.length};},
  async deleteMany({where}:any){if(failure)throw new Error('private storage detail');const found=[...map].filter(([key,value])=>match(key,value,where));for(const[key]of found)map.delete(key);return {count:found.length};},
 });
 const account={async findUnique({where}:any){return structuredClone(accounts.get(where.id)??null);}};
 const prisma={account,systemSetting:settings(rows),async $transaction<T>(work:(tx:any)=>Promise<T>,options:any){transactions++;assert.deepEqual(options,{isolationLevel:'Serializable'});
  const pending=queue.then(async()=>{if(conflicts>0){conflicts--;throw {code:'P2034'};}const staged=structuredClone(rows);const result=await work({account,systemSetting:settings(staged)});rows.clear();for(const[k,v]of staged)rows.set(k,v);return result;});queue=pending.then(()=>undefined,()=>undefined);return pending;}};
 const calls:string[]=[];let time=new Date('2026-12-19T10:00:00Z');
 const transport:CloudTransport={async probe(){calls.push('probe');return {ok:true,checkedAt:time.toISOString()};},async list(){calls.push('list');return {entries:[],trail:[]};},async download(){calls.push('download');return Buffer.from('<html>remote</html>');},async upload(){calls.push('upload');},async mkdir(){calls.push('mkdir');},async rename(){calls.push('rename');},async remove(){calls.push('remove');}};
 const env={PUBLIC_BASE_URL:'https://bonni.example.invalid',BONNI_CLOUD_GOOGLE_CLIENT_ID:'fixture-client-id',BONNI_CLOUD_GOOGLE_CLIENT_SECRET:'fixture-client-secret'};
 const configuration=createCloudProviderConfig({prisma,env});
 const oauth:CloudOAuth={async begin(client){return {authorizationUrl:`https://accounts.google.com/o/oauth2/v2/auth?client_id=${client.clientId}`,state:'A'.repeat(43),secret:{state:'A'.repeat(43),verifier:'V'.repeat(43)}};},async exchange(){calls.push('exchange');return {accessToken:ACCESS,refreshToken:REFRESH,tokenType:'Bearer',expiresAt:new Date(time.getTime()+3600000).toISOString()};},async refresh(){calls.push('refresh');return {accessToken:ACCESS+'-next',refreshToken:REFRESH+'-next',tokenType:'Bearer',expiresAt:new Date(time.getTime()+3600000).toISOString()};}};
 const repository=createCloudRepository({prisma});
 const options={repository,transport,configuration,oauth,now:()=>time,newId:()=>randomUUID()};const service=createCloudConnectionService(options);
 const connect=async(owner=ALICE,input:unknown=INPUT)=>{const grant=await service.start(owner,input);return (await service.complete(owner,{grantId:grant.grantId,provider:grant.provider,state:grant.state,code:'synthetic-authorization-code'})).connection;};
 return {rows,accounts,prisma,repository,service,options,oauth,transport,configuration,env,calls,connect,setTime:(value:string)=>{time=new Date(value);},failWrites:()=>{failure=true;},conflict:(n:number)=>{conflicts=n;},transactions:()=>transactions};
}
