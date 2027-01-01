export const CORE_X_RESTORE_LAYOUT = 'core-x-managed/v1';
const roots = Object.freeze({storageRoot:'/target-bonni/product/storage',configurationRoot:'/target-modules',runSystemRoot:'/target-bonni'});
const fail = code => { throw Object.assign(new Error(code),{code}); };

/** Fixed helper mounts: the complete Bonni volume plus separate module
 * packages. Routing remains host authority and is excluded from file restore. */
export function resolveRestoreLayout(profile, expectedLayout) {
  const layout = profile.layout;
  if (expectedLayout !== undefined && layout !== expectedLayout) fail('RESTORE_PROFILE_LAYOUT_MISMATCH');
  if (layout === undefined) return {routingRoot:profile.runSystemRoot,runSystemProtected:['system/database-routing.json','system/data-domain-routing.json','controller','program-slots','.bonni-source-update'],runSystemControl:['controller','program-slots','.bonni-source-update']};
  if (layout !== CORE_X_RESTORE_LAYOUT) fail('RESTORE_PROFILE_LAYOUT_UNSUPPORTED');
  for (const [name,value] of Object.entries(roots)) if (profile[name] !== value) fail('RESTORE_CORE_X_ROOT_MISMATCH');
  if (profile.backupRoot !== roots.storageRoot+'/system/backups') fail('RESTORE_CORE_X_BACKUP_ROOT_MISMATCH');
  if (profile.runtimeUid !== 1000 || profile.runtimeGid !== 1000) fail('RESTORE_CORE_X_RUNTIME_OWNER_MISMATCH');
  return {routingRoot:roots.runSystemRoot+'/runtime',runSystemProtected:['runtime/system/database-routing.json','runtime/system/data-domain-routing.json','runtime/system/core-x-emergency-routing.json.pending','runtime/controller','runtime/program-slots','runtime/.bonni-source-update'],runSystemControl:['runtime/controller','runtime/program-slots','runtime/.bonni-source-update'],snapshotExclusions:[roots.runSystemRoot+'/runtime/system/core-x-emergency-routing.json.pending',roots.storageRoot+'/system/update-center',roots.storageRoot+'/system/update-runner'],roots};
}
