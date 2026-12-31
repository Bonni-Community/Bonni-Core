import * as oauth from 'oauth4webapi';
import type { CloudConfig,CloudTokens } from './cloud-contracts.js';
import { cloudRequest,type CloudHttpClient } from './cloud-http.js';
import { CLOUD_OAUTH_METADATA,type CloudClientConfig } from './cloud-config.js';
import { CloudConnectionError } from './cloud-repository.js';
const fail=(code:string,status=400):never=>{throw new CloudConnectionError(code,status);};
export type CloudGrantSecret={state:string;verifier:string};
/** OAuth library retains state/PKCE protocol validation; transport retains fixed-host TLS policy. */
export function createCloudOAuth(options:{request?:CloudHttpClient;now?:()=>Date}={}) {
  const request=options.request??cloudRequest;
  const customFetch:NonNullable<oauth.HttpRequestOptions<'POST',URLSearchParams>[typeof oauth.customFetch]>=async(url,init)=>{
    const result=await request(url,{method:init.method,headers:Object.fromEntries(new Headers(init.headers).entries()),body:init.body.toString(),responseLimit:1024*1024,timeoutMs:20000,policy:'oauth'});
    return new Response(new Uint8Array(result.bytes),{status:result.status,headers:result.headers});
  };
  const tokenOptions={ [oauth.customFetch]:customFetch,signal:()=>AbortSignal.timeout(25000) };
  const normalizeTokens=(value:oauth.TokenEndpointResponse,previous?:CloudTokens):CloudTokens=>{
    if(value.token_type.toLowerCase()!=='bearer'||typeof value.access_token!=='string'||!value.access_token||value.access_token.length>65536)return fail('CLOUD_OAUTH_FAILED',502);
    const refresh=value.refresh_token??previous?.refreshToken;
    if(refresh!==undefined&&(typeof refresh!=='string'||!refresh||refresh.length>65536))return fail('CLOUD_OAUTH_FAILED',502);
    const seconds=value.expires_in;
    if(seconds!==undefined&&(!Number.isFinite(seconds)||seconds<=0||seconds>31536000))return fail('CLOUD_OAUTH_FAILED',502);
    return {accessToken:value.access_token,tokenType:'Bearer',...(refresh?{refreshToken:refresh}:{}),...(seconds?{expiresAt:new Date((options.now?.()??new Date()).getTime()+seconds*1000).toISOString()}: {})};
  };
  function auth(client:CloudClientConfig){return {as:CLOUD_OAUTH_METADATA[client.provider],client:{client_id:client.clientId},authentication:oauth.ClientSecretPost(client.clientSecret)};}
  return {
    async begin(client:CloudClientConfig,config:CloudConfig){
      const state=oauth.generateRandomState(),verifier=oauth.generateRandomCodeVerifier(),challenge=await oauth.calculatePKCECodeChallenge(verifier);
      const url=new URL(CLOUD_OAUTH_METADATA[config.provider].authorization_endpoint);
      const scopes=config.provider==='onedrive'?`offline_access ${config.readOnly?'Files.Read':'Files.ReadWrite'}`:config.provider==='google'?`https://www.googleapis.com/auth/${config.readOnly?'drive.readonly':'drive'}`
        :config.provider==='dropbox'?`files.metadata.read files.content.read${config.readOnly?'':' files.content.write'}`:config.readOnly?'root_readonly':'root_readwrite';
      for(const [key,value]of Object.entries({client_id:client.clientId,response_type:'code',redirect_uri:client.redirectUri,state,code_challenge:challenge,code_challenge_method:'S256',scope:scopes}))url.searchParams.set(key,value);
      if(config.provider==='google'){url.searchParams.set('access_type','offline');url.searchParams.set('prompt','consent');}
      if(config.provider==='dropbox')url.searchParams.set('token_access_type','offline');
      if(config.provider==='onedrive')url.searchParams.set('response_mode','query');
      return {authorizationUrl:url.href,state,secret:{state,verifier}};
    },
    async exchange(client:CloudClientConfig,secret:CloudGrantSecret,input:{state:string;code:string}):Promise<CloudTokens>{
      try{const c=auth(client),parameters=oauth.validateAuthResponse(c.as,c.client,new URLSearchParams({state:input.state,code:input.code}),secret.state);
        const response=await oauth.authorizationCodeGrantRequest(c.as,c.client,c.authentication,parameters,client.redirectUri,secret.verifier,tokenOptions);
        return normalizeTokens(await oauth.processAuthorizationCodeResponse(c.as,c.client,response));
      }catch{return fail('CLOUD_OAUTH_FAILED',502);}
    },
    async refresh(client:CloudClientConfig,previous:CloudTokens):Promise<CloudTokens>{
      if(!previous.refreshToken)return fail('CLOUD_RECONNECT_REQUIRED',401);
      try{const c=auth(client),response=await oauth.refreshTokenGrantRequest(c.as,c.client,c.authentication,previous.refreshToken,tokenOptions);
        return normalizeTokens(await oauth.processRefreshTokenResponse(c.as,c.client,response),previous);
      }catch{return fail('CLOUD_RECONNECT_REQUIRED',401);}
    },
  };
}
export type CloudOAuth=ReturnType<typeof createCloudOAuth>;
