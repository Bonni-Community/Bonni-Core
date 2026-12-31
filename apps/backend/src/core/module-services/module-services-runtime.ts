import { createHash, randomUUID } from 'node:crypto';
import { getDiagnosticRequest } from '../logger/diagnostic-context.js';
import { getProcessingJobAuthorization } from '../background-jobs/job-authority-context.js';
import {getVerifiedRequestSessionAssurance, type RequestSessionAssurance} from '../../platform/auth/request-identity/request-identity-context.js';
import {createHelferPort, HELFER_VERSION, type HelferPort} from '../helfer/bonni-helfer.js';
import {getVerifiedRequestIdentity,type RequestIdentity} from '../../platform/auth/request-identity/request-identity-context.js';

export const MODULE_SERVICES_VERSION = 'bonni.module-services/v1' as const;
export const MEMBER_AREA_SERVICE = { id: 'memberArea', version: 'bonni.member-area/v1' } as const;
/** Match the Core SYSTEM_ADMIN gate on verified, personal identities; never use role display labels. */
function canAdministerSystem(actor:RequestIdentity):boolean {
  if(actor.type!=='ADMIN' && actor.type!=='MEMBER')return false;
  const norm=(s:string)=>s.trim().toUpperCase().replaceAll('.','_');
  return actor.permissions.some(p=>p==='*'||norm(p)==='SYSTEM_ADMIN') ||
    actor.roles.some(r=>['ADMIN','SYSTEM_ADMIN'].includes(norm(r)));
}
export const canReviewSystemErasure=canAdministerSystem;

type Offer = {id:string; version:string; operations:string[]; control?:boolean};
type Use = Offer & {provider:string; permission:string; permissionAnyOf?: string[]};
export type ModuleServiceContext = Readonly<{sourceModule:string; actorAccountId:string; assertActive():void;
  retention?: import('../../platform/auth/users/erasure-retention-vault.js').RetentionBridge }>;
export type ModuleServiceProvider = {version:string; invoke(operation:string,input:unknown,context:ModuleServiceContext):Promise<unknown>};
export type ModuleServicesPort = {
  contractVersion:typeof MODULE_SERVICES_VERSION;
  readonly helfer?: HelferPort;
  features: Readonly<{ accountErasureCycle: 'bonni.account-erasure/v2'; retentionArchive: 'bonni.retention/v1'; permissionAnyOf?: 'bonni.module-permission-any-of/v1' }>;
  register(id:string,provider:ModuleServiceProvider):void;
  /** Read-only presence of a declared partner; safe for scheduled work without an actor. */
  connectionState(provider:string):Promise<Readonly<{installed:boolean;enabled:boolean}>>;
  invoke(provider:string,id:string,version:string,operation:string,input:unknown):Promise<any>;
};
/** Host-owned bindings are not properties of the context handed to a module. */
export type VerifiedModuleServiceCall = Readonly<{
  providerModule: string; sourceModule: string; id: string; version: string; operation: string;
  inputDigest: string; permission: string | null; kind: 'user' | 'control' | 'erasure'; requestId: string;
  identity: RequestIdentity | null; session: RequestSessionAssurance | null;
  assertActive(): void;
  authorizeContinuation?: () => Promise<void>;
}>;
const callBindings = new WeakMap<object, VerifiedModuleServiceCall>();
export function getVerifiedModuleServiceCall(context: object): VerifiedModuleServiceCall | null {
  return callBindings.get(context) ?? null;
}
function bindCall(context: ModuleServiceContext, call: Omit<VerifiedModuleServiceCall,
  'inputDigest' | 'requestId' | 'identity' | 'session' | 'assertActive'>, input: unknown): ModuleServiceContext {
  const continuation = getProcessingJobAuthorization();
  if (continuation && (continuation.moduleKey !== call.sourceModule || continuation.accountId !== getVerifiedRequestIdentity()?.accountId)) {
    throw Object.assign(new Error('MODULE_SERVICE_CONTINUATION_INVALID'), { code: 'MODULE_SERVICE_CONTINUATION_INVALID', statusCode: 403 });
  }
  callBindings.set(context, Object.freeze({ ...call,
    inputDigest: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
    requestId: getDiagnosticRequest()?.requestId || randomUUID(),
    identity: getVerifiedRequestIdentity(), session: getVerifiedRequestSessionAssurance(),
    assertActive: context.assertActive,
    ...(continuation ? { authorizeContinuation: continuation.assertAuthorized } : {}),
  }));
  return context;
}

const issue=(code:string,statusCode:number)=>Object.assign(new Error(code),{code,statusCode});
const record=(v:unknown):v is Record<string,any>=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v);
const moduleId=(v:unknown)=>typeof v==='string'&&/^(?:app|addon|plugin)\.[a-z0-9][a-z0-9.-]{0,90}$/.test(v)&&!v.includes('..');
const identifier=(v:unknown)=>typeof v==='string'&&/^[a-z][a-zA-Z0-9.-]{0,79}$/.test(v);
const version=(v:unknown)=>typeof v==='string'&&/^[a-z][a-z0-9.-]{1,90}\/v[1-9][0-9]*$/.test(v);
function offer(v:unknown){return record(v)&&identifier(v.id)&&version(v.version)&&Array.isArray(v.operations)&&v.operations.length>0&&v.operations.length<=64&&new Set(v.operations).size===v.operations.length&&v.operations.every(identifier);}

/** Module-owned contracts. Core validates declarations and transports values; it interprets no business data. */
export function validateModuleServicesManifest(manifest:Record<string,any>):string[]{
  const declaration=manifest.metadata?.moduleServices,requested=manifest.dependsOn?.includes('core.module-services');
  if(!requested&&declaration===undefined)return [];
  const errors:string[]=[];
  if(!requested||!record(declaration)||Object.keys(declaration).some(k=>!['provides','consumes','connections'].includes(k))){return ['core.module-services benötigt metadata.moduleServices mit provides/consumes.'];}
  const provided=declaration.provides??[],consumed=declaration.consumes??[],connections=declaration.connections??[];
  if(!Array.isArray(connections)||connections.length>32||connections.some(v=>!moduleId(v))||new Set(connections).size!==connections.length)errors.push('Ungültige deklarierte Modulverbindungen.');
  const rights=[...(Array.isArray(manifest.permissions)?manifest.permissions:Array.isArray(manifest.permissions?.provides)?manifest.permissions.provides:[]),...(Array.isArray(manifest.permissions?.requires)?manifest.permissions.requires:[])];
  // One declaration and one permission set per exact contract. Components
  // are validated above against grammars which exclude the ':' separator.
  if (!Array.isArray(provided) || provided.length > 16 ||
      provided.some(v => !offer(v) || Object.keys(v).some(k => !['id','version','operations','control'].includes(k))) ||
      provided.some(v => v.control !== undefined && (v.control !== true || v.version !== 'bonni.module-maintenance/v1' ||
        v.operations.some((op:string) => !['status','configure','export'].includes(op)))) ||
      new Set(provided.map(v => v.id + ':' + v.version)).size !== provided.length) {
    errors.push('Ungültige angebotene Modulschnittstellen.');
  }
  if (!Array.isArray(consumed) || consumed.length > 32 ||
      consumed.some(v => !offer(v) || !moduleId(v.provider) || typeof v.permission !== 'string' || !rights.includes(v.permission)
        || v.permissionAnyOf !== undefined && (!Array.isArray(v.permissionAnyOf) || !v.permissionAnyOf.length
          || v.permissionAnyOf.length > 8 || new Set(v.permissionAnyOf).size !== v.permissionAnyOf.length
          || !v.permissionAnyOf.includes(v.permission) || v.permissionAnyOf.some((p:unknown) => typeof p !== 'string' || !rights.includes(p)))
        || Object.keys(v).some(k => !['id','version','operations','provider','permission','permissionAnyOf'].includes(k))) ||
      new Set(consumed.map(v => v.provider + ':' + v.id + ':' + v.version)).size !== consumed.length) {
    errors.push('Ungültige angeforderte Modulschnittstellen oder fehlende deklarierte Berechtigung.');
  }
  return errors;
}

export function validDocumentPages(value:unknown):value is number[] {
  return Array.isArray(value) && value.length >= 1 && value.length <= 4
    && Array.from(value).every(mask => Number.isSafeInteger(mask) && mask >= 0 && mask <= 0x3fffffff);
}
type Classification = {reason:'clear';kind:'TILL'|'INVOICE'|'CONTRACT'}
  | {reason:'empty'|'uncertain'|'conflict';kind:null};

export function createModuleServicesRegistry(options: {connectionState?: (provider:string)=>Promise<{installed:boolean;enabled:boolean}>} = {}){
  type Slot={module:string; offer:Offer; provider:ModuleServiceProvider; active:boolean};
  // Each (module, id) has one owner. Its versions are published together,
  // so a partially staged update can never shadow a working older provider.
  type Versions = Map<string, Slot>;
  const active = new Map<string, Versions>();
  const current = (key:string, slot:Slot) => slot.active && active.get(key)?.get(slot.offer.version) === slot;
  function erasureTarget(key:string, inspectionOnly:boolean) {
    // The erasure scheduler predates explicit version selection. Pick the
    // newest understood interface *before* validating the operation; never
    // retry a denied or failed call on an older interface.
    const versions = active.get(key);
    return versions?.get('bonni.account-erasure/v3') ?? versions?.get('bonni.account-erasure/v2')
      ?? (inspectionOnly ? versions?.get('bonni.account-erasure/v1') : undefined);
  }
  function classificationTarget(accountId:string) {
    const actor=getVerifiedRequestIdentity();
    if (!actor?.personId || !['MEMBER','ADMIN'].includes(actor.type) || actor.accountId!==accountId)
      throw issue('DOCUMENT_CLASSIFICATION_SOURCE_DENIED',403);
    const target=active.get('addon.bonni-helfer:documentClassification')?.get('bonni.document-classification/v1');
    return target?.active && target.offer.version==='bonni.document-classification/v1'
      && target.offer.operations.includes('classify') ? target : undefined;
  }
  return Object.freeze({
    documentClassificationAvailable(accountId:string) {
      return !!classificationTarget(accountId);
    },
    /** A personal archive sends one feature mask per page, never a file, OCR text or access rules. */
    async invokeDocumentClassification(accountId:string,input:unknown):Promise<Classification> {
      const target=classificationTarget(accountId);
      if (!target) throw issue('DOCUMENT_CLASSIFICATION_UNAVAILABLE',503);
      if (!record(input) || Object.keys(input).join(',')!=='pages' || !validDocumentPages(input.pages))
        throw issue('DOCUMENT_CLASSIFICATION_INPUT_INVALID',400);
      const context:ModuleServiceContext=Object.freeze({
        sourceModule:'core.document-archive',actorAccountId:accountId,
        assertActive(){
          if (classificationTarget(accountId)!==target) throw issue('DOCUMENT_CLASSIFICATION_UNAVAILABLE',503);
        },
      });
      context.assertActive();
      const result=await target.provider.invoke('classify',{pages:[...input.pages]},context);
      context.assertActive();
      if (record(result) && Object.keys(result).sort().join(',')==='kind,reason') {
        const {kind,reason}=result;
        if (reason==='clear' && (kind==='TILL'||kind==='INVOICE'||kind==='CONTRACT')) return {kind,reason};
        if (kind===null && (reason==='empty'||reason==='uncertain'||reason==='conflict')) return {kind:null,reason};
      }
      throw issue('DOCUMENT_CLASSIFICATION_RESULT_INVALID',503);
    },
    /** Host-only archive worker bridge. The account comes from Core authentication. */
    async invokeArchiveTools(accountId:string, operation:'capability'|'inspect'|'extract', input:unknown={}) {
      const actor=getVerifiedRequestIdentity();
      if(!actor||!actor.personId||!['MEMBER','ADMIN'].includes(actor.type)||actor.accountId!==accountId)throw issue('ARCHIVE_TOOLS_SOURCE_DENIED',403);
      if(!['capability','inspect','extract'].includes(operation))throw issue('ARCHIVE_TOOLS_INPUT_INVALID',400);
      const key='addon.docker:archiveTools',target=active.get(key)?.get('bonni.archive-tools/v1');
      if(!target?.active)throw issue('ARCHIVE_TOOLS_UNAVAILABLE',503);
      if(target.offer.version!=='bonni.archive-tools/v1'||!target.offer.operations.includes(operation))throw issue('ARCHIVE_TOOLS_UNAVAILABLE',503);
      if(!record(input))throw issue('ARCHIVE_TOOLS_INPUT_INVALID',400);
      if(operation==='capability'){
        if(Object.keys(input).length)throw issue('ARCHIVE_TOOLS_INPUT_INVALID',400);
      }else{
        const allowed=operation==='inspect'?['bytes']:['bytes','entryIds'];
        if(Object.keys(input).some(field=>!allowed.includes(field))||!(input.bytes instanceof Uint8Array)||!input.bytes.byteLength||input.bytes.byteLength>25*1024*1024)throw issue('ARCHIVE_TOOLS_INPUT_INVALID',400);
        if(operation==='extract'&&(!Array.isArray(input.entryIds)||input.entryIds.length!==1||typeof input.entryIds[0]!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.entryIds[0])))throw issue('ARCHIVE_TOOLS_INPUT_INVALID',400);
      }
      const context:ModuleServiceContext=Object.freeze({sourceModule:'core.archive-tools',actorAccountId:actor.accountId,assertActive(){
        if(!current(key,target))throw issue('ARCHIVE_TOOLS_UNAVAILABLE',503);
      }});
      context.assertActive();
      const result=await target.provider.invoke(operation,structuredClone(input),context);
      context.assertActive();
      if(!record(result))throw issue('ARCHIVE_TOOLS_RESULT_INVALID',503);
      if(operation==='capability'){
        if(typeof result.installed!=='boolean'||typeof result.available!=='boolean'||result.available&&!result.installed)throw issue('ARCHIVE_TOOLS_RESULT_INVALID',503);
        return {installed:result.installed,available:result.available,...(typeof result.message==='string'?{message:result.message.slice(0,300)}:{})};
      }
      const entry=(raw:unknown)=>{
        if(!record(raw)||typeof raw.id!=='string'||raw.id.length>128||typeof raw.path!=='string'||raw.path.length>1024
          ||!Number.isSafeInteger(raw.size)||raw.size<0||raw.size>25*1024*1024)throw issue('ARCHIVE_TOOLS_RESULT_INVALID',503);
        return {id:raw.id,path:raw.path,size:raw.size};
      };
      if(operation==='inspect'){
        if(typeof result.format!=='string'||result.format.length>20||!Array.isArray(result.entries)||result.entries.length>500)throw issue('ARCHIVE_TOOLS_RESULT_INVALID',503);
        let total=0;
        const entries=result.entries.map((raw:unknown)=>{
          const value=entry(raw);if(!record(raw)||!['file','directory'].includes(raw.type))throw issue('ARCHIVE_TOOLS_RESULT_INVALID',503);
          total+=value.size;if(total>100*1024*1024)throw issue('ARCHIVE_TOOLS_LIMIT',413);
          return {...value,type:raw.type};
        });
        return {format:result.format,entries};
      }
      if(!Array.isArray(result.files)||result.files.length!==1)throw issue('ARCHIVE_TOOLS_RESULT_INVALID',503);
      const raw=result.files[0],value=entry(raw);
      if(!record(raw)||!(raw.bytes instanceof Uint8Array)||raw.bytes.byteLength!==value.size)throw issue('ARCHIVE_TOOLS_RESULT_INVALID',503);
      return {files:[{...value,bytes:new Uint8Array(raw.bytes)}]};
    },
    /** Host-only. The auth routes supply the account from the verified session. */
    async invokeMemberArea(
      module: string,
      accountId: string,
      operation: 'status' | 'confirmPrivacy',
      input: { version: string; language?: "de" | "en" } | Record<string, never> = {},
    ) {
      if (!moduleId(module) || !module.startsWith('app.') || !accountId
        || !['status', 'confirmPrivacy'].includes(operation)) throw issue('MEMBER_AREA_OPERATION_DENIED',403);
      const key = module + ':' + MEMBER_AREA_SERVICE.id;
      const target = active.get(key)?.get(MEMBER_AREA_SERVICE.version);
      if (!target?.active || target.offer.version !== MEMBER_AREA_SERVICE.version
        || !target.offer.operations.includes(operation)) throw issue('MEMBER_AREA_UNAVAILABLE',404);
      const context: ModuleServiceContext = Object.freeze({
        sourceModule: 'core.member-area',
        actorAccountId: accountId,
        assertActive() {
          if (!current(key,target)) throw issue('MEMBER_AREA_UNAVAILABLE',404);
        },
      });
      context.assertActive();
      const result = await target.provider.invoke(operation, structuredClone(input), context);
      context.assertActive();
      return structuredClone(result);
    },
    /** Host scheduler only; absent from every module runtime capability. */
    async cycleAccountErasure(module:string, operation:string, subject:unknown, approvedBy:string, retention?:import('../../platform/auth/users/erasure-retention-vault.js').RetentionBridge){
      if(!moduleId(module)||!['freeze','inspect','erase','verify','retentionPreview'].includes(operation)||!approvedBy)throw issue('ERASURE_OPERATION_DENIED',403);
      const key=module+':accountErasure',slot=erasureTarget(key,false);
      if(!slot?.active||!['bonni.account-erasure/v2','bonni.account-erasure/v3'].includes(slot.offer.version)||!slot.offer.operations.includes(operation))throw issue('ERASURE_PARTICIPANT_UNAVAILABLE',503);
      const context:ModuleServiceContext=Object.freeze({sourceModule:'core.account-erasure-cycle',actorAccountId:approvedBy,...(retention?{retention}:{}),assertActive(){if(!current(key,slot))throw issue('ERASURE_PARTICIPANT_UNAVAILABLE',503);}});
      context.assertActive();const result=await slot.provider.invoke(operation,structuredClone(subject),context);context.assertActive();return structuredClone(result);
    },
    // Host-only. The runtime handed to an app never exposes this method.
    async inspectAccountErasure(module:string, subject:Readonly<{requestId:string;accountIds:string[];personIds:string[];memberIds:string[]}>){
      const actor=getVerifiedRequestIdentity();
      if(!actor || !canReviewSystemErasure(actor))throw issue('ACCOUNT_ERASURE_REVIEW_DENIED',403);
      if(!moduleId(module))throw issue('ACCOUNT_ERASURE_INSPECTION_UNAVAILABLE',503);
      const key=module+':accountErasure', slot=erasureTarget(key,true);
      if(!slot?.active || !['bonni.account-erasure/v1','bonni.account-erasure/v2','bonni.account-erasure/v3'].includes(slot.offer.version) || !slot.offer.operations.includes('inspect'))throw issue('ACCOUNT_ERASURE_INSPECTION_UNAVAILABLE',503);
      const ctx:ModuleServiceContext=Object.freeze({sourceModule:'core.account-erasure',actorAccountId:actor.accountId,assertActive(){
        if(!current(key,slot))throw issue('MODULE_SERVICE_CALL_CANCELLED',503);
      }});
      ctx.assertActive();
      const result=await slot.provider.invoke('inspect',structuredClone(subject),ctx);
      ctx.assertActive();
      return result;
    },
    async invokeControl(module:string,operation:string,input:unknown={}){
      const identity=getVerifiedRequestIdentity();
      if(!identity)throw issue('MODULE_SERVICE_AUTHENTICATION_REQUIRED',401);
      if(!canAdministerSystem(identity))throw issue('MODULE_SERVICE_PERMISSION_DENIED',403);
      if(!moduleId(module)||!['status','configure','export'].includes(operation))throw issue('MODULE_SERVICE_OPERATION_DENIED',403);
      const key=module+':maintenance',target=active.get(key)?.get('bonni.module-maintenance/v1');
      if(!target?.active||target.offer.control!==true||target.offer.version!=='bonni.module-maintenance/v1')throw issue('MODULE_MAINTENANCE_UNAVAILABLE',404);
      if(!target.offer.operations.includes(operation))throw issue('MODULE_SERVICE_OPERATION_DENIED',403);
      const capture=module==='addon.capture'&&operation!=='status';
      const request=input as {scope?:unknown;task?:unknown;action?:unknown}|null;
      // Four compressed photos may be aligned together in receipt training.
      const assembly=capture&&operation==='configure'&&request?.scope==='training'&&request.task==='receipt'&&request.action==='assemble';
      const inputLimit=assembly?4_010_000:capture?1_228_800:64*1024;
      let value:unknown;
      try{const json=JSON.stringify(input);if(!json||Buffer.byteLength(json)>inputLimit)throw Error();value=JSON.parse(json);}catch{throw issue('MODULE_SERVICE_INPUT_INVALID',400);}
      const context:ModuleServiceContext=Object.freeze({sourceModule:'core.control-center',actorAccountId:identity.accountId,assertActive(){if(!current(key,target))throw issue('MODULE_SERVICE_CALL_CANCELLED',503);}});
      bindCall(context,{providerModule:module,sourceModule:context.sourceModule,id:'maintenance',version:target.offer.version,operation,permission:null,kind:'control'},value);
      context.assertActive();const result=await target.provider.invoke(operation,value,context);context.assertActive();return structuredClone(result);
    },
    stage(module:string,manifest:Record<string,any>){
    if(manifest.key!==module||validateModuleServicesManifest(manifest).length)throw issue('MODULE_SERVICES_MANIFEST_INVALID',500);
    const offers:Offer[]=structuredClone(manifest.metadata?.moduleServices?.provides??[]),uses:Use[]=structuredClone(manifest.metadata?.moduleServices?.consumes??[]);
    const connections:string[]=structuredClone(manifest.metadata?.moduleServices?.connections??[]);
    const owned=new Map<string,Versions>();let live=false,disposed=false;
    const helfer=manifest.metadata?.bonniHelfer===HELFER_VERSION ? createHelferPort(()=>{
      if(!live||disposed)throw issue('MODULE_SERVICE_CALLER_INACTIVE',503);
      if(!getVerifiedRequestIdentity()?.accountId)throw issue('MODULE_SERVICE_AUTHENTICATION_REQUIRED',401);
    }) : undefined;
    const runtime:ModuleServicesPort=Object.freeze({contractVersion:MODULE_SERVICES_VERSION,
      ...(helfer ? {helfer} : {}),
      features:Object.freeze({accountErasureCycle:'bonni.account-erasure/v2' as const,retentionArchive:'bonni.retention/v1' as const,permissionAnyOf:'bonni.module-permission-any-of/v1' as const}),
      register(id,provider){
        const contract = provider?.version;
        if (live || disposed || owned.get(id)?.has(contract)) throw issue('MODULE_SERVICE_REGISTRATION_CLOSED',409);
        const declaration = offers.find(v => v.id === id && v.version === contract);
        if (!declaration || typeof provider.invoke !== 'function') throw issue('MODULE_SERVICE_DECLARATION_REQUIRED',403);
        const versions = owned.get(id) ?? new Map<string, Slot>();
        versions.set(contract, {
          module, offer: structuredClone(declaration),
          provider: {version:contract, invoke:provider.invoke.bind(provider)}, active:false,
        });
        owned.set(id,versions);
      },
      async connectionState(provider){
        if(!live||disposed)throw issue('MODULE_SERVICE_CALLER_INACTIVE',503);
        if(!moduleId(provider)||(!connections.includes(provider)&&!uses.some(use=>use.provider===provider)))throw issue('MODULE_SERVICE_OPERATION_DENIED',403);
        if(!options.connectionState)throw issue('MODULE_CONNECTION_STATE_UNAVAILABLE',503);
        let state:{installed:boolean;enabled:boolean};
        try{state=await options.connectionState(provider);}catch{throw issue('MODULE_CONNECTION_STATE_UNAVAILABLE',503);}
        if(!live||disposed)throw issue('MODULE_SERVICE_CALLER_INACTIVE',503);
        if(typeof state?.installed!=='boolean'||typeof state?.enabled!=='boolean'||(!state.installed&&state.enabled))throw issue('MODULE_CONNECTION_STATE_INVALID',503);
        return Object.freeze({installed:state.installed,enabled:state.enabled});
      },
      async invoke(provider,id,contract,operation,input){
        if(!live||disposed)throw issue('MODULE_SERVICE_CALLER_INACTIVE',503);
        const use=uses.find(v=>v.provider===provider&&v.id===id&&v.version===contract&&v.operations.includes(operation));
        if(!use)throw issue('MODULE_SERVICE_OPERATION_DENIED',403);
        const identity=getVerifiedRequestIdentity();
        if(!identity)throw issue('MODULE_SERVICE_AUTHENTICATION_REQUIRED',401);
        const permission=(use.permissionAnyOf??[use.permission]).find(p=>identity.permissions.includes(p));
        if(!permission)throw issue('MODULE_SERVICE_PERMISSION_DENIED',403);
        const key = provider + ':' + id;
        const versions = active.get(key);
        if (!versions) throw issue('MODULE_SERVICE_UNAVAILABLE',503);
        const target = versions.get(contract);
        if (!target?.active || !target.offer.operations.includes(operation)) throw issue('MODULE_SERVICE_VERSION_UNSUPPORTED',409);
        // Host bridges carry additional identity, input and permission checks.
        // A consumer declaration must never turn them into ordinary RPC calls.
        if (target.offer.control || id === 'maintenance' || id === 'accountErasure' || id === 'memberArea' ||
            key === 'addon.docker:archiveTools' || key === 'addon.bonni-helfer:documentClassification') {
          throw issue('MODULE_SERVICE_OPERATION_DENIED',403);
        }
        let value:unknown;
        try{const json=JSON.stringify(input);if(!json||Buffer.byteLength(json)>48*1024*1024)throw Error();value=JSON.parse(json);}catch{throw issue('MODULE_SERVICE_INPUT_INVALID',400);}
        const context:ModuleServiceContext=Object.freeze({sourceModule:module,actorAccountId:identity.accountId,assertActive(){if(disposed||!live||!current(key,target))throw issue('MODULE_SERVICE_CALL_CANCELLED',503);}});
        bindCall(context,{providerModule:provider,sourceModule:module,id,version:contract,operation,permission,kind:'user'},value);
        context.assertActive();const result=await target.provider.invoke(operation,value,context);context.assertActive();
        return structuredClone(result);
      }
    });
    return Object.freeze({runtime,
      activate(){
        if(disposed)throw issue('MODULE_SERVICE_CALLER_INACTIVE',503);
        if (offers.some(v => !owned.get(v.id)?.has(v.version))) throw issue('MODULE_SERVICE_PROVIDER_MISSING',500);
        if ([...owned.keys()].some(id => active.has(module + ':' + id))) throw issue('MODULE_SERVICE_PROVIDER_ALREADY_ACTIVE',409);
        for (const [id,versions] of owned) {
          for (const slot of versions.values()) slot.active = true;
          active.set(module + ':' + id,versions);
        }
        live = true;
      },
      dispose(){
        live = false;
        disposed = true;
        for (const [id,versions] of owned) {
          for (const slot of versions.values()) slot.active = false;
          const key = module + ':' + id;
          if (active.get(key) === versions) active.delete(key);
        }
      },
    });
  }});
}
export const moduleServicesRegistry=createModuleServicesRegistry({
  async connectionState(provider){
    const {listInstalledModulesStrict}=await import('../../platform/module-manager/registry/index.js');
    const partner=(await listInstalledModulesStrict()).find(module=>module.key===provider);
    return {installed:Boolean(partner?.installed),enabled:Boolean(partner?.installed&&partner.enabled)};
  },
});
