/** Test-only HTTP driver: actual login/MFA and addon/native actions, no identity injection. */
export function createDockerUpdateToolClient(options:{origin:string;login:string;password:string;secondFactorCode?:(challenge:Record<string,unknown>)=>Promise<string>;privateIngress?:string}){
 const origin=new URL(options.origin);if(origin.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||origin.pathname!=='/'||origin.username||origin.password)throw Error('DOCKER_HTTP_FIXTURE_LOOPBACK_REQUIRED');
 let token:string|undefined;
 async function request(route:string,body?:unknown,anonymous=false){
  if(!route.startsWith('/api/'))throw Error('DOCKER_HTTP_FIXTURE_ROUTE_INVALID');
  const response=await fetch(new URL(route,origin),{signal:AbortSignal.timeout(30000),method:body===undefined?'GET':'POST',headers:{Origin:origin.origin,'X-Bonni-Request':'1',...(body===undefined?{}:{'content-type':'application/json'}),...(!anonymous&&token?{authorization:'Bearer '+token}:{}),...(options.privateIngress?{'x-bonni-private-ingress':options.privateIngress}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const value=await response.json() as Record<string,any>;return{status:response.status,body:value};
 }
 function requireSuccess(result:{status:number;body:Record<string,any>}){if(result.status!==200){const code=result.body.error;throw Error('DOCKER_HTTP_FIXTURE_REJECTED:'+result.status+':'+(typeof code==='string'&&/^[A-Z][A-Z0-9_]{2,100}$/.test(code)?code:'UNCLASSIFIED'));}return result.body;}
 return{
  async login(){
   let result=await request('/api/identity/auth/login',{login:options.login,password:options.password},true);
   if(result.status===202){if(!options.secondFactorCode||!result.body.challenge?.id)throw Error('DOCKER_HTTP_FIXTURE_SECOND_FACTOR_REQUIRED');const code=await options.secondFactorCode(result.body.challenge);result=await request('/api/identity/auth/login/2fa',{challengeId:result.body.challenge.id,code},true);}
   const value=requireSuccess(result);if(typeof value.accessToken!=='string'||value.accessToken.length<20)throw Error('DOCKER_HTTP_FIXTURE_TOKEN_MISSING');token=value.accessToken;return{authenticated:true};
  },
  async status(){if(!token)throw Error('DOCKER_HTTP_FIXTURE_LOGIN_REQUIRED');return requireSuccess(await request('/api/addons/bonni-network/core-update/status'));},
  async action(operation:'prepare'|'install'|'rollback',reviewId?:string){
   if(!token)throw Error('DOCKER_HTTP_FIXTURE_LOGIN_REQUIRED');const current=reviewId||requireSuccess(await request('/api/addons/bonni-network/core-update/status')).reviewId;
   if(typeof current!=='string'||!/^[a-f0-9]{64}$/.test(current))throw Error('DOCKER_HTTP_FIXTURE_REVIEW_REQUIRED');
   return requireSuccess(await request('/api/addons/bonni-network/core-update/action',{operation,reviewId:current,acknowledge:'core-update'}));
  },
  async nativeStatus(){if(!token)throw Error('DOCKER_HTTP_FIXTURE_LOGIN_REQUIRED');return requireSuccess(await request('/api/system/update-center'));},
 };
}
