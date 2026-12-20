import { createHash,randomUUID } from 'node:crypto';
import { createModulePrivateDataRuntime } from '../../../../platform/security/crypto/module-private-data-runtime.js';
import { CloudClientError,type CloudConfig,type CloudTokens,type CloudTransport } from './cloud-contracts.js';
import { normalizeCloudConfig,normalizeCloudPath } from './cloud-paths.js';
import { cloudClientTransport } from './cloud-client.js';
import { createCloudProviderConfig,type CloudProviderConfigService } from './cloud-config.js';
import { createCloudOAuth,type CloudOAuth,type CloudGrantSecret } from './cloud-oauth.js';
import { createCloudRepository,CloudConnectionError,cloudConnectionId,cloudOwnerId,cloudRevision,type CloudRepository,type StoredCloudConnection } from './cloud-repository.js';
export const CLOUD_INPUT_FIELDS=['name','provider','folder','readOnly'] as const;
const FIELD='cloud.tokens.v1',GRANT_FIELD='cloud.grant.v1',MAX_UPLOAD=25*1024*1024;
const fail=(code:string,status=400):never=>{throw new CloudConnectionError(code,status);};
export function cloudConfigInput(value:unknown):Record<string,unknown>{
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!(CLOUD_INPUT_FIELDS as readonly string[]).includes(key)))return fail('CLOUD_CONFIG_INVALID');
  return value as Record<string,unknown>;
}
type PrivateData=Pick<ReturnType<typeof createModulePrivateDataRuntime>,'encrypt'|'decrypt'>;
export function createCloudConnectionService(options:{repository?:CloudRepository;transport?:CloudTransport;privateData?:PrivateData;configuration?:CloudProviderConfigService;oauth?:CloudOAuth;now?:()=>Date;newId?:()=>string}={}) {
  const repository=options.repository??createCloudRepository(),transport=options.transport??cloudClientTransport;
  const configuration=options.configuration??createCloudProviderConfig(),oauth=options.oauth??createCloudOAuth();
  const privateData=options.privateData??createModulePrivateDataRuntime('core.cloud-connections');
  const now=()=>options.now?.()??new Date(),id=()=>cloudConnectionId(options.newId?.()??randomUUID());
  const subject=(owner:string,connectionId:string)=>`${Buffer.from(cloudOwnerId(owner),'utf8').toString('hex')}:${cloudConnectionId(connectionId)}`;
  function seal(owner:string,connectionId:string,field:string,value:unknown){
    const encrypted=privateData.encrypt(subject(owner,connectionId),field,JSON.stringify(value));if(!encrypted)return fail('CLOUD_STORAGE_UNAVAILABLE',503);return encrypted;
  }
  function unseal<T>(owner:string,connectionId:string,field:string,encrypted:string):T{
    try{const plain=privateData.decrypt(subject(owner,connectionId),field,encrypted);if(!plain)throw new Error();return JSON.parse(plain) as T;}catch{return fail('CLOUD_STORAGE_UNAVAILABLE',503);}
  }
  function tokens(owner:string,row:StoredCloudConnection):CloudTokens{
    const value=unseal<CloudTokens>(owner,row.id,FIELD,row.tokensEncrypted);
    if(value.tokenType!=='Bearer'||typeof value.accessToken!=='string'||!value.accessToken||value.accessToken.length>65536||/[\r\n\u0000]/u.test(value.accessToken)
      ||value.refreshToken!==undefined&&(typeof value.refreshToken!=='string'||!value.refreshToken||value.refreshToken.length>65536)
      ||value.expiresAt!==undefined&&!Number.isFinite(Date.parse(value.expiresAt)))return fail('CLOUD_STORAGE_UNAVAILABLE',503);
    return {accessToken:value.accessToken,tokenType:'Bearer',...(value.refreshToken?{refreshToken:value.refreshToken}:{}),...(value.expiresAt?{expiresAt:value.expiresAt}:{})};
  }
  const publicConnection=(row:StoredCloudConnection)=>({id:row.id,...normalizeCloudConfig(row.config),revision:row.revision,createdAt:row.createdAt,updatedAt:row.updatedAt,checkedAt:row.checkedAt,connected:!row.reconnectRequired&&!row.refreshPending,reconnectRequired:Boolean(row.reconnectRequired||row.refreshPending)});
  async function loaded(owner:string,connectionId:string){const row=await repository.get(owner,cloudConnectionId(connectionId));return {row,config:normalizeCloudConfig(row.config)};}
  async function authorized(owner:string,connectionId:string){
    let {row,config}=await loaded(owner,connectionId);
    if(row.reconnectRequired)return fail('CLOUD_RECONNECT_REQUIRED',401);
    if(row.refreshPending)return fail('CLOUD_REFRESH_IN_PROGRESS',409);
    let current=tokens(owner,row);
    if(current.expiresAt&&Date.parse(current.expiresAt)<=now().getTime()+60000){
      if(!current.refreshToken)return fail('CLOUD_RECONNECT_REQUIRED',401);
      const client=await configuration.resolve(config.provider);
      if(client.binding!==row.clientBinding)return fail('CLOUD_RECONNECT_REQUIRED',401);
      const lease=randomUUID(),pending={...row,refreshPending:lease,revision:row.revision+1,updatedAt:now().toISOString()};
      // A committed pending marker has no expiry takeover: uncertain rotation after
      // a crash requires reconnect rather than replaying a single-use refresh token.
      await repository.replace(owner,pending,row.revision);row=pending;
      try{
        current=await oauth.refresh(client,current);
        const next={...row,tokensEncrypted:seal(owner,row.id,FIELD,current),tokenVersion:row.tokenVersion+1,revision:row.revision+1,updatedAt:now().toISOString()};delete next.refreshPending;
        await repository.replace(owner,next,row.revision);row=next;
      }catch(error){
        const failed={...row,reconnectRequired:true,revision:row.revision+1,updatedAt:now().toISOString()};
        try{await repository.replace(owner,failed,row.revision);}catch{}
        throw error;
      }
    }
    return {row,config,tokens:current};
  }
  async function operation<T>(owner:string,connectionId:string,write:boolean,work:(value:Awaited<ReturnType<typeof authorized>>)=>Promise<T>){
    const value=await authorized(owner,connectionId);
    if(write&&value.config.readOnly)return fail('CLOUD_READ_ONLY',403);
    try{return await work(value);}catch(error){
      if(error instanceof CloudClientError&&error.code==='CLOUD_AUTH_FAILED'){
        try{await repository.replace(owner,{...value.row,reconnectRequired:true,revision:value.row.revision+1,updatedAt:now().toISOString()},value.row.revision);}catch{}
      }
      throw error;
    }
  }
  return {
    configuration,
    async list(owner:string,canManageConfiguration=false){const rows=await repository.list(owner);return {connections:rows.map(publicConnection),providers:await configuration.list(canManageConfiguration),capabilities:{folderDelete:false}};},
    async providers(owner:string,canManageConfiguration=false){await repository.assertOwner(owner);return {providers:await configuration.list(canManageConfiguration)};},
    async start(owner:string,input:unknown){
      await repository.assertOwner(owner);if((await repository.list(owner)).length>=100)return fail('CLOUD_CONNECTION_LIMIT',409);
      const config=normalizeCloudConfig(cloudConfigInput(input)),client=await configuration.resolve(config.provider),grantId=id(),started=await oauth.begin(client,config);
      const timestamp=now(),expiresAt=new Date(timestamp.getTime()+10*60000).toISOString();
      const secretEncrypted=seal(owner,grantId,GRANT_FIELD,started.secret);
      await repository.createGrant(owner,{schemaVersion:1,id:grantId,ownerId:owner,provider:config.provider,config,secretEncrypted,stateHash:createHash('sha256').update(started.state).digest('hex'),configRevision:client.binding,revision:1,createdAt:timestamp.toISOString(),expiresAt});
      return {grantId,provider:config.provider,state:started.state,authorizationUrl:started.authorizationUrl,expiresAt};
    },
    async complete(owner:string,input:unknown){
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['grantId','provider','state','code'].includes(key)))return fail('CLOUD_REQUEST_INVALID');
      const raw=input as Record<string,unknown>,grantId=cloudConnectionId(raw.grantId);
      if(typeof raw.state!=='string'||!/^[A-Za-z0-9_-]{43,128}$/.test(raw.state)||typeof raw.code!=='string'||!raw.code||raw.code.length>8192||/[\u0000-\u0020\u007f]/u.test(raw.code))return fail('CLOUD_GRANT_INVALID');
      const grant=await repository.getGrant(owner,grantId);
      if(grant.provider!==raw.provider||Date.parse(grant.expiresAt)<=now().getTime()||createHash('sha256').update(raw.state).digest('hex')!==grant.stateHash)return fail('CLOUD_GRANT_INVALID');
      const client=await configuration.resolve(grant.provider);if(client.binding!==grant.configRevision)return fail('CLOUD_GRANT_INVALID',409);
      const secret=unseal<CloudGrantSecret>(owner,grantId,GRANT_FIELD,grant.secretEncrypted);
      // Invalid state cannot consume a valid grant; valid competing completions
      // must win this database CAS before any token endpoint request occurs.
      if(secret.state!==raw.state||typeof secret.verifier!=='string')return fail('CLOUD_GRANT_INVALID');
      await repository.consumeGrant(owner,grantId,grant.revision);
      const received=await oauth.exchange(client,secret,{state:raw.state,code:raw.code});
      const connectionId=id(),tokensEncrypted=seal(owner,connectionId,FIELD,received),config=normalizeCloudConfig(grant.config);
      const result=await transport.probe(config,received),timestamp=now().toISOString();
      const row:StoredCloudConnection={schemaVersion:1,id:connectionId,ownerId:owner,config,tokensEncrypted,tokenVersion:1,clientBinding:client.binding,revision:1,createdAt:timestamp,updatedAt:timestamp,checkedAt:result.checkedAt};
      await repository.create(owner,row);return {connection:publicConnection(row)};
    },
    async cancel(owner:string,grantId:string){await repository.cancelGrant(owner,cloudConnectionId(grantId));return {ok:true};},
    async update(owner:string,connectionId:string,input:unknown,revision:number){
      cloudRevision(revision);const {row,config:previous}=await loaded(owner,connectionId);if(row.revision!==revision)return fail('CLOUD_REVISION_CONFLICT',409);
      const config=normalizeCloudConfig({...previous,...cloudConfigInput(input)});
      if(config.provider!==previous.provider||config.folder!==previous.folder||previous.readOnly&&!config.readOnly)return fail('CLOUD_REAUTHORIZATION_REQUIRED',409);
      const next={...row,config,revision:revision+1,updatedAt:now().toISOString()};await repository.replace(owner,next,revision);return {connection:publicConnection(next)};
    },
    async testSaved(owner:string,connectionId:string){return operation(owner,connectionId,false,value=>transport.probe(value.config,value.tokens));},
    async disconnect(owner:string,connectionId:string,revision:number){await repository.remove(owner,cloudConnectionId(connectionId),cloudRevision(revision));return {ok:true};},
    async listEntries(owner:string,connectionId:string,input:unknown){const path=normalizeCloudPath(input,{allowEmpty:true});return operation(owner,connectionId,false,async value=>({connection:publicConnection(value.row),path,...await transport.list(value.config,value.tokens,path),capabilities:{folderDelete:false}}));},
    async download(owner:string,connectionId:string,input:unknown){const path=normalizeCloudPath(input,{allowEmpty:false});return operation(owner,connectionId,false,async value=>({bytes:await transport.download(value.config,value.tokens,path),fileName:'Cloud-Datei',contentType:'application/octet-stream'}));},
    async upload(owner:string,connectionId:string,input:unknown,bytes:Buffer){const path=normalizeCloudPath(input,{target:true,allowEmpty:false});if(!Buffer.isBuffer(bytes)||bytes.length>MAX_UPLOAD)return fail('CLOUD_UPLOAD_INVALID',413);return operation(owner,connectionId,true,async value=>{await transport.upload(value.config,value.tokens,path,bytes);return {ok:true};});},
    async mkdir(owner:string,connectionId:string,input:unknown){const path=normalizeCloudPath(input,{target:true,allowEmpty:false});return operation(owner,connectionId,true,async value=>{await transport.mkdir(value.config,value.tokens,path);return {ok:true};});},
    async rename(owner:string,connectionId:string,from:unknown,to:unknown){const source=normalizeCloudPath(from,{allowEmpty:false}),target=normalizeCloudPath(to,{target:true,allowEmpty:false});return operation(owner,connectionId,true,async value=>{await transport.rename(value.config,value.tokens,source,target);return {ok:true};});},
    async remove(owner:string,connectionId:string,input:unknown,kind:'file'|'directory'){const path=normalizeCloudPath(input,{allowEmpty:false});if(kind==='directory'){await repository.get(owner,cloudConnectionId(connectionId));return fail('CLOUD_DIRECTORY_DELETE_UNSUPPORTED',405);}if(kind!=='file')return fail('CLOUD_PATH_INVALID');return operation(owner,connectionId,true,async value=>{await transport.remove(value.config,value.tokens,path,kind);return {ok:true};});},
  };
}
export type CloudConnectionService=ReturnType<typeof createCloudConnectionService>;
