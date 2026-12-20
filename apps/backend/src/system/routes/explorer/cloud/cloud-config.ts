import { createHash } from 'node:crypto';
import { createModulePrivateDataRuntime } from '../../../../platform/security/crypto/module-private-data-runtime.js';
import { CLOUD_PROVIDERS, type CloudProvider } from './cloud-contracts.js';
import { CloudConnectionError } from './cloud-repository.js';

export const CLOUD_OAUTH_METADATA = {
  onedrive: { issuer:'https://login.microsoftonline.com/common/v2.0', authorization_endpoint:'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token_endpoint:'https://login.microsoftonline.com/common/oauth2/v2.0/token' },
  google: { issuer:'https://accounts.google.com', authorization_endpoint:'https://accounts.google.com/o/oauth2/v2/auth', token_endpoint:'https://oauth2.googleapis.com/token' },
  dropbox: { issuer:'https://www.dropbox.com', authorization_endpoint:'https://www.dropbox.com/oauth2/authorize', token_endpoint:'https://api.dropboxapi.com/oauth2/token' },
  box: { issuer:'https://api.box.com', authorization_endpoint:'https://account.box.com/api/oauth2/authorize', token_endpoint:'https://api.box.com/oauth2/token' },
} as const;
export type CloudClientConfig = { provider:CloudProvider; clientId:string; clientSecret:string; redirectUri:string; binding:string };
type PrivateData = Pick<ReturnType<typeof createModulePrivateDataRuntime>,'encrypt'|'decrypt'>;
const FIELD='oauth.client.v1';
const fail=(code:string,status=400):never=>{throw new CloudConnectionError(code,status);};
export function cloudProvider(input:unknown):CloudProvider {
  if(typeof input!=='string'||!CLOUD_PROVIDERS.includes(input as CloudProvider)) return fail('CLOUD_CONFIG_INVALID');
  return input as CloudProvider;
}
function credential(input:unknown,max:number):string {
  if(typeof input!=='string'||!input||input.length>max||/[\u0000-\u0020\u007f]/u.test(input)) return fail('CLOUD_CONFIG_INVALID');
  return input;
}
export function createCloudProviderConfig(options:{prisma?:any;privateData?:PrivateData;env?:NodeJS.ProcessEnv}={}) {
  const database=async()=>options.prisma??(await import('../../../../core/database/database.js')).getServerPrismaClient('core');
  const privateData=options.privateData??createModulePrivateDataRuntime('core.cloud-provider-config');
  const env=options.env??process.env;
  const redirect=(provider:CloudProvider):string|null=>{
    try {const base=new URL(env.PUBLIC_BASE_URL||'');if(base.protocol!=='https:'||base.username||base.password||base.search||base.hash||base.pathname!=='/')return null;
      return new URL(`/api/system/explorer/workspace/cloud-oauth/callback/${provider}`,base).href;
    } catch {return null;}
  };
  async function loaded(provider:CloudProvider) {
    const envId=env[`BONNI_CLOUD_${provider.toUpperCase()}_CLIENT_ID`];
    const envSecret=env[`BONNI_CLOUD_${provider.toUpperCase()}_CLIENT_SECRET`];
    const callback=redirect(provider);
    // Compose forwards unset optional values as empty strings. Both empty
    // values mean no override; a partial/nonempty pair remains wholly
    // operator-managed and must never be completed from database secrets.
    if((envId??'')!==''||(envSecret??'')!=='') {
      let credentials:null|{clientId:string;clientSecret:string}=null;
      try{credentials={clientId:credential(envId,1024),clientSecret:credential(envSecret,4096)};}catch{}
      return {revision:0,credentials,redirectUri:callback,source:'environment' as const};
    }
    const row=await (await database()).systemSetting.findUnique({where:{key:`cloud-oauth-provider:${provider}`},select:{value:true}});
    if(!row)return {revision:0,credentials:null,redirectUri:callback,source:'none' as const};
    const value=row.value;
    if(value?.schemaVersion!==1||!Number.isSafeInteger(value.revision)||value.revision<1||typeof value.encrypted!=='string') return fail('CLOUD_STORAGE_UNAVAILABLE',503);
    try{
      const plain=privateData.decrypt(provider,FIELD,value.encrypted);const parsed=JSON.parse(plain!);
      return {revision:Number(value.revision),credentials:{clientId:credential(parsed.clientId,1024),clientSecret:credential(parsed.clientSecret,4096)},redirectUri:callback,source:'database' as const};
    }catch{return fail('CLOUD_STORAGE_UNAVAILABLE',503);}
  }
  async function status(providerInput:unknown,canManageConfiguration=false) {
    const provider=cloudProvider(providerInput), value=await loaded(provider);
    const configured=Boolean(value.credentials&&value.redirectUri);
    return {provider,configured,configurationRequired:!configured,clientId:value.credentials?.clientId??null,hasClientSecret:Boolean(value.credentials?.clientSecret),redirectUri:value.redirectUri,
      canManageConfiguration,writable:canManageConfiguration&&value.source!=='environment',source:value.source,revision:value.revision};
  }
  return {
    status,
    async list(canManageConfiguration=false){return Promise.all(CLOUD_PROVIDERS.map(provider=>status(provider,canManageConfiguration)));},
    async resolve(providerInput:unknown):Promise<CloudClientConfig>{
      const provider=cloudProvider(providerInput),value=await loaded(provider);
      if(!value.credentials||!value.redirectUri)return fail('CLOUD_CONFIGURATION_REQUIRED',503);
      const binding=createHash('sha256').update(JSON.stringify([provider,value.credentials.clientId,value.credentials.clientSecret,value.redirectUri,value.revision])).digest('hex');
      return {provider,...value.credentials,redirectUri:value.redirectUri,binding};
    },
    async update(providerInput:unknown,input:unknown,revision:number) {
      const provider=cloudProvider(providerInput);
      if(!Number.isSafeInteger(revision)||revision<0)return fail('CLOUD_REVISION_REQUIRED',428);
      if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['clientId','clientSecret'].includes(key)))return fail('CLOUD_CONFIG_INVALID');
      const raw=input as Record<string,unknown>,previous=await loaded(provider);
      if(previous.source==='environment')return fail('CLOUD_CONFIG_ENV_MANAGED',409);
      if(previous.revision!==revision)return fail('CLOUD_REVISION_CONFLICT',409);
      const clientId=credential(raw.clientId,1024);
      if(raw.clientSecret===undefined&&previous.credentials?.clientId!==clientId)return fail('CLOUD_CLIENT_SECRET_REQUIRED',409);
      const clientSecret=credential(raw.clientSecret??previous.credentials?.clientSecret,4096);
      const encrypted=privateData.encrypt(provider,FIELD,JSON.stringify({clientId,clientSecret}));if(!encrypted)return fail('CLOUD_STORAGE_UNAVAILABLE',503);
      const client=await database();if(typeof client.$transaction!=='function')return fail('CLOUD_STORAGE_UNAVAILABLE',503);
      for(let attempt=0;attempt<3;attempt++)try{
        await client.$transaction(async(tx:any)=>{
          const key=`cloud-oauth-provider:${provider}`,value={schemaVersion:1,revision:revision+1,encrypted};
          if(revision===0)await tx.systemSetting.create({data:{key,value}});
          else if((await tx.systemSetting.updateMany({where:{key,value:{path:['revision'],equals:revision}},data:{value}})).count!==1)fail('CLOUD_REVISION_CONFLICT',409);
        },{isolationLevel:'Serializable'});break;
      }catch(error){const code=(error as {code?:string})?.code;if(code==='P2002')return fail('CLOUD_REVISION_CONFLICT',409);if(code!=='P2034')throw error;if(attempt===2)return fail('CLOUD_STORAGE_UNAVAILABLE',503);}
      return {configuration:await status(provider,true)};
    },
  };
}
export type CloudProviderConfigService=ReturnType<typeof createCloudProviderConfig>;
