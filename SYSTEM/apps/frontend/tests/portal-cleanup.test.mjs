import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Window} from 'happy-dom';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {canOpenLaunchTarget,getAssignedTargets,getWorkspaceForLaunchTarget,getLaunchTarget} from '../src/system/auth/accessPolicy.js';
import {getInitialActiveTarget,isRetiredPortalLocation,getInitialRouteIntent,resolveInitialRouteIntent} from '../src/system/auth/appShellRouting.js';
import {canOpenMembers,getMemberNavigation,getNativeApplicationMemberEntry} from '../src/system/auth/memberNavigation.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const user={accountId:'member-test',type:'MEMBER',displayName:'Mario',allowedApps:['app.stueberlapp','app.bonni-helfer','app.bonnihelfer','app.example-missing'],moduleAccess:[{kind:'app',moduleKey:'app.stueberlapp',workspace:'MEMBER'}]};
const shell={identity:{type:'MEMBER',accountId:'member-test'},permissions:{memberNavigation:[{key:'app.stueberlapp:stueberl',app:'app.stueberlapp',section:'stueberl',label:'Mein Stüberl',presentation:'application'}],navigation:[{appRoute:'app.stueberlapp',label:'StüberlApp',workspace:'MEMBER'},{appRoute:'app.bonni-helfer',label:'Bonni Helfer'},{appRoute:'app.bonnihelfer',label:'bonnihelfer'}]}};

test('only retired helper applications disappear from existing assignments',()=>{
  assert.deepEqual(getAssignedTargets(user,shell),['app.stueberlapp','app.example-missing']);
  for(const key of ['app.bonni-helfer','app.bonnihelfer','#app.bonnihelfer','app-bonni-helfer'])assert.equal(canOpenLaunchTarget(key,user,shell),false,key);
  assert.equal(canOpenLaunchTarget('app.example-missing',user,shell),true);
  assert.equal(getLaunchTarget(user,shell),'home');
  assert.equal(getLaunchTarget({...user,type:'TERMINAL',defaultApp:'app.bonnihelfer'},shell),'home');
});
test('legacy member and helper bookmarks return to the portal while other routes retain their policy',()=>{
  for(const [pathname,hash] of [['/members',''],['/members/',''],['/members/stueberl',''],['/','#members'],['/','#/members'],['/','#app.bonni-helfer'],['/','#app.bonnihelfer']]){
    assert.ok(isRetiredPortalLocation(pathname,hash));assert.equal(getInitialActiveTarget(pathname,'app.stueberlapp',hash),'home');
  }
  for(const [pathname,hash] of [['/',''],['/my-documents',''],['/members-other',''],['/','#app.example-missing'],['/','#app.bonnihelfer-tools']])assert.equal(isRetiredPortalLocation(pathname,hash),false);
  assert.equal(getInitialActiveTarget('/my-documents','home'),'my-documents');assert.equal(getInitialActiveTarget('/control-center/update','home'),'control-center');
  assert.equal(resolveInitialRouteIntent({intent:getInitialRouteIntent('/control-center/update'),authenticated:true,authorizationReady:true,systemUpdateAllowed:false}).state,'denied');
});
test('native application member context retains profiles without creating access or workspace grants',()=>{
  assert.equal(canOpenMembers(user,shell),true);assert.equal(getWorkspaceForLaunchTarget('app.stueberlapp',user,shell),'MEMBER');assert.equal(getMemberNavigation(user,shell).length,1);
  assert.equal(getNativeApplicationMemberEntry('app.stueberlapp',user,shell,'MEMBER')?.section,'stueberl');
  assert.equal(getNativeApplicationMemberEntry('app.stueberlapp',user,shell,'WAREHOUSE'),null);
  assert.equal(getNativeApplicationMemberEntry('app.stueberlapp',{type:'MEMBER'},{permissions:{memberNavigation:shell.permissions.memberNavigation}},'MEMBER'),null);
  assert.equal(getNativeApplicationMemberEntry('app.stueberlapp',{...user,type:'TERMINAL'},{permissions:shell.permissions},'MEMBER'),null);
});

async function browser(url,work){
  const window=new Window({url}),names=['window','document','navigator','HTMLElement','Node','Event','IS_REACT_ACT_ENVIRONMENT','__portalSession','__featureContexts'];
  const saved=new Map(names.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const key of names.slice(0,6))Object.defineProperty(globalThis,key,{value:key==='window'?window:window[key],configurable:true});
  globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  const React=await import('react'),{act}=React,{createRoot}=await import('react-dom/client');
  await mkdir(path.join(root,'node_modules'),{recursive:true});const temp=await mkdtemp(path.join(root,'node_modules/.portal-view-'));
  const host=document.createElement('div');document.body.append(host);const mount=createRoot(host);
  async function component(entry,mocks={}){
    const output=path.join(temp,'view.mjs');
    await build({entryPoints:[path.join(root,'src',entry)],outfile:output,bundle:true,format:'esm',platform:'node',jsx:'automatic',external:['react','react-dom'],loader:{'.css':'empty'},plugins:[{name:'portal-route-fixtures',setup(plugin){
      plugin.onResolve({filter:/.*/},args=>{const match=Object.keys(mocks).find(key=>args.path.endsWith(key));return match?{path:match,namespace:'fixture'}:undefined;});
      plugin.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:mocks[args.path],loader:'js'}));
    }}]});return (await import(pathToFileURL(output).href)).default;
  }
  try{return await work({window,host,React,act,component,render:async node=>act(()=>mount.render(node))});}
  finally{await act(()=>mount.unmount());await window.happyDOM.cancelAsync();await window.happyDOM.close();await rm(temp,{recursive:true,force:true});for(const key of names){const descriptor=saved.get(key);if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}}
}
test('the actual UserPanel omits removed pages and preserves settings, documents and logout',async()=>browser('https://bonni.example/',async({host,React,act,component,render})=>{
  const Panel=await component('system/auth/UserPanel.jsx'),calls=[];
  await render(React.createElement(Panel,{user,shell,onOpenIndex:()=>calls.push('index'),onOpenMembers:()=>calls.push('members'),onOpenMySettings:()=>calls.push('settings'),onOpenMyDocuments:()=>calls.push('documents'),onLogout:()=>calls.push('logout')}));
  const open=()=>act(()=>host.querySelector('.bonni-user-panel__trigger').click());await open();
  assert.deepEqual([...host.querySelectorAll('[role=menuitem]')].map(node=>node.textContent),['Bonni Core','Einstellungen','Dokumente','Abmelden']);
  assert.doesNotMatch(host.textContent,/Mein Dashboard|Mitglieder/);
  for(const [label,call] of [['Bonni Core','index'],['Einstellungen','settings'],['Dokumente','documents'],['Abmelden','logout']]){
    if(!host.querySelector('[role=menu]'))await open();await act(()=>[...host.querySelectorAll('[role=menuitem]')].find(node=>node.textContent===label).click());assert.equal(calls.at(-1),call);assert.equal(host.querySelector('[role=menu]'),null);
  }assert.ok(!calls.includes('members'));
}));

const mocks={
  'featureModuleApi.js':`export async function fetchFeatureModule(){return null;}export function featureModuleId(m){return String(m?.key||m?.id||"").trim();}export function featureModuleDisplayName(m){const manifest=m?.manifest&&typeof m.manifest==="object"?m.manifest:{};return m?.displayName||m?.name||m?.label||manifest.name||manifest.label||featureModuleId(m)||"Modulpaket";}export function isFeatureModuleActive(m){return Boolean(m?.enabled);}`,
  'useSession.js':`export default function useSession(){return globalThis.__portalSession;}`,
  'LoginView.jsx':`import {createElement as h} from 'react';export default function View(){return h('main',null,'Anmelden');}`,
  'BrandContext.jsx':`export function useBranding(){return {branding:{displayName:'Bonni Core',logo:{width:40,height:40}}};}`,
  'BrandLogo.jsx':`export default function View(){return null;}`,
  'BrandSloganBanner.jsx':`export default function View(){return null;}`,
  'ControlCenter.jsx':`import {createElement as h} from 'react';export default function View(){return h('main',null,'Control Center');}`,
  'FeatureModuleHost.jsx':`import {createElement as h} from 'react';export default function View(props){globalThis.__featureContexts.push(props);return h('main',{'data-native-app':props.moduleId},h('button',{onClick:props.onBack},'Zurück zum Portal'));}`,
  'ShellAddonDock.jsx':`export default function View(){return null;}`,
  'MySettingsPage.jsx':`import {createElement as h} from 'react';export default function View(props){return h('button',{onClick:props.onClose},'Einstellungen schließen');}`,
  'ExplorerPage.jsx':`import {createElement as h} from 'react';export default function View(props){return h('button',{onClick:props.onBack},'Dokumente schließen');}`,
  'BonniDesktopPage.jsx':`import {createElement as h} from 'react';export default function View(props){return h('button',{onClick:props.onBack},'Dokumente schließen');}`,
  'moduleMediaQueue.ts':`export function setMediaUploadSession(){}`,
  'runtimeEndpointRouter.js':`export function getRuntimeEndpointState(){return {mode:'normal'};}export function subscribeRuntimeEndpoint(){return ()=>{};}export function resetRuntimeEndpoint(){}`,
};
function session(){return {token:'synthetic-session',user,shell,shellLoading:false,allowedWorkspaces:['MEMBER'],activeArea:'MEMBER',setActiveArea(){},reloadShell(){},logout(){},endRevokedSession(){},suspendRevokedSession(){},applyOwnProfile(){}};}
test('the actual shell redirects member bookmarks then opens the native Stüberl member application',async()=>browser('https://bonni.example/members',async({host,React,act,component,render})=>{
  globalThis.__portalSession=session();globalThis.__featureContexts=[];const Shell=await component('system/auth/AppShell.jsx',mocks);await render(React.createElement(Shell));
  assert.equal(window.location.pathname,'/');assert.equal(host.querySelector('.bonni-member-area'),null);assert.doesNotMatch(host.textContent,/Mein Dashboard|Stüberl-Datenschutz/);assert.equal(globalThis.__featureContexts.length,0);assert.equal(host.querySelectorAll('[data-index-slot]').length,24);
  const apps=[...host.querySelectorAll('.bonni-launcher__tile')];assert.ok(!apps.some(node=>/helfer/i.test(node.getAttribute('aria-label')||'')));
  const app=apps.find(node=>node.getAttribute('aria-label')?.startsWith('StüberlApp öffnen'));assert.ok(app);await act(()=>app.click());
  const context=globalThis.__featureContexts.at(-1);assert.equal(context.moduleId,'app.stueberlapp');assert.equal(context.activeWorkspace,'MEMBER');assert.equal(context.memberSection,'stueberl');assert.equal(context.onOpenMembers,undefined);assert.equal(host.querySelector('.bonni-member-area'),null);
  await act(()=>host.querySelector('[data-native-app] button').click());assert.equal(window.location.pathname,'/');assert.equal(host.querySelectorAll('[data-index-slot]').length,24);
}));
test('retired helper bookmarks and later history changes never mount the obsolete helper page',async()=>browser('https://bonni.example/#app.bonnihelfer',async({host,React,act,component,render})=>{
  globalThis.__portalSession=session();globalThis.__featureContexts=[];const Shell=await component('system/auth/AppShell.jsx',mocks);await render(React.createElement(Shell));assert.equal(window.location.hash,'');assert.equal(globalThis.__featureContexts.length,0);assert.ok(host.querySelector('.bonni-launcher'));
  await act(()=>{window.history.replaceState(null,'','/#app.bonni-helfer');window.dispatchEvent(new Event('hashchange'));});assert.equal(window.location.hash,'');assert.equal(globalThis.__featureContexts.length,0);assert.ok(host.querySelector('.bonni-launcher'));
}));
test('unrelated unregistered apps keep their explicit unavailable display',async()=>browser('https://bonni.example/',async({host,React,component,render})=>{
  const View=await component('system/feature-modules/FeatureModuleUnavailable.jsx');await render(React.createElement(View,{moduleId:'app.example-missing',reason:'not-found',onBack(){}}));assert.match(host.textContent,/app\.example-missing/);assert.match(host.textContent,/im System nicht registriert/);assert.ok(host.querySelector('button'));
}));
