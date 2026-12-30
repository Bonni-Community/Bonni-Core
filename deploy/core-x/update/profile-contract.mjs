/** Fixed layout and source-controlled execution admission; no environment override. */
import {readFileSync} from 'node:fs';
import {CORE_X_MANAGED_RUNNABLE} from '../../../apps/backend/src/system/update-runner/deployment-profile.mjs';

export const MANAGED_PROFILE = 'core-x-managed/v1';
export const MANAGED_BUNDLE_ROOT = '/opt/bonni-managed-core-x';
export const MANAGED_DRAFT_GATE = Object.freeze(['node','/opt/bonni/core/deploy/core-x/update/installation-gate.mjs']);
const reference = JSON.parse(readFileSync(new URL('./compose.yaml', import.meta.url), 'utf8'));
const reference18 = JSON.parse(readFileSync(new URL('./compose.pg18.yaml', import.meta.url), 'utf8'));
function fail(code) { throw Object.assign(new Error(code), {code}); }
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

export function managedComposeTemplate(major=16){if(![16,18].includes(major))fail('CORE_X_MANAGED_POSTGRES_MAJOR_REQUIRED');return structuredClone(major===18?reference18:reference);}
export function validateManagedDraft(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).sort().join(',') !== 'config,existingResources,hostProjectRoot,postgresMajor,profile') fail('CORE_X_MANAGED_INPUT_INVALID');
  if (input.profile !== MANAGED_PROFILE) fail('CORE_X_MANAGED_PROFILE_REQUIRED');
  if (input.hostProjectRoot !== MANAGED_BUNDLE_ROOT) fail('CORE_X_MANAGED_FIXED_BUNDLE_REQUIRED');
  if (![16,18].includes(input.postgresMajor)) fail('CORE_X_MANAGED_POSTGRES_MAJOR_REQUIRED');
  // There is no implicit adoption path, including an apparently empty old volume.
  if (!Array.isArray(input.existingResources) || input.existingResources.length) fail('CORE_X_MANAGED_FRESH_INSTALL_ONLY');
  if (canonical(input.config) !== canonical(input.postgresMajor===18?reference18:reference)) fail('CORE_X_MANAGED_DRAFT_LAYOUT_MISMATCH');
  const expectedReadiness=CORE_X_MANAGED_RUNNABLE?'implemented-admitted':'implemented-admission-blocked';
  if ([reference,reference18].some(template=>template['x-bonni-readiness']!==expectedReadiness)) fail('CORE_X_MANAGED_ADMISSION_REQUIRED');
  return Object.freeze({profile:MANAGED_PROFILE, draftValidated:true, canInstall:CORE_X_MANAGED_RUNNABLE,
    readiness:CORE_X_MANAGED_RUNNABLE?'admitted':'admission-blocked',
    reason:CORE_X_MANAGED_RUNNABLE?'CORE_X_MANAGED_ADMITTED':'CORE_X_MANAGED_DOCKER_ACCEPTANCE_REQUIRED'});
}

const required=['BONNI_UPDATE_DEPLOYMENT_PROFILE','BONNI_POSTGRES_MAJOR','BONNI_CORE_IMAGE','BONNI_RESTORE_HELPER_IMAGE','BONNI_UPDATE_RUNNER_IMAGE','BONNI_HTTP_PROXY_IMAGE','BONNI_RUNTIME_PROXY_IMAGE','BONNI_DATABASE_IMAGE','SYSTEM_VERSION','BONNI_HTTP_PORT','BONNI_ADDON_APPARMOR_ABI'];
export function parseManagedReleaseEnvironment(text){
 if(typeof text!=='string'||text.length>16384||/[\0\r]/.test(text))fail('CORE_X_MANAGED_RELEASE_INVALID');
 const env={};
 for(const line of text.split('\n')){
  if(!line||line.startsWith('#'))continue;
  const found=/^([A-Z][A-Z0-9_]*)=([^\s"'`$\\]*)$/.exec(line);
  if(!found||!required.includes(found[1])&&!['BONNI_PUBLIC_BASE_URL','BONNI_SYSTEM_NAME'].includes(found[1])||Object.hasOwn(env,found[1]))fail('CORE_X_MANAGED_RELEASE_INVALID');
  env[found[1]]=found[2];
 }
 if(required.some(key=>!env[key])||env.BONNI_UPDATE_DEPLOYMENT_PROFILE!==MANAGED_PROFILE||!['16','18'].includes(env.BONNI_POSTGRES_MAJOR)||!['3','4'].includes(env.BONNI_ADDON_APPARMOR_ABI)||!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(env.SYSTEM_VERSION)||!/^\d{2,5}$/.test(env.BONNI_HTTP_PORT)||Number(env.BONNI_HTTP_PORT)<1024||Number(env.BONNI_HTTP_PORT)>65535)fail('CORE_X_MANAGED_RELEASE_INVALID');
 for(const key of required.filter(key=>key.endsWith('_IMAGE')))if(!/^sha256:[a-f0-9]{64}$/.test(env[key])&&!/^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/.test(env[key]))fail('CORE_X_MANAGED_PINNED_IMAGE_REQUIRED');
 if(env.BONNI_PUBLIC_BASE_URL){let url;try{url=new URL(env.BONNI_PUBLIC_BASE_URL);}catch{fail('CORE_X_MANAGED_RELEASE_INVALID');}if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash)fail('CORE_X_MANAGED_RELEASE_INVALID');}
 return Object.freeze(env);
}
