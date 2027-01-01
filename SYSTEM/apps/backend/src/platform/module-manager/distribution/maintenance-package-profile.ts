const applications = {
  KONTORAPP: {kind: 'app', id: 'KONTORAPP', key: 'app.kontorapp', domain: 'kontor', provision: 'provision-kontor-domain.mjs', method: 'provisionKontorDomain'},
  STUEBERLAPP: {kind: 'app', id: 'STUEBERLAPP', key: 'app.stueberlapp', domain: 'stueberl', provision: 'provision-stueberl-domain.mjs', method: 'provisionStueberlDomain'},
} as const;
const hub = {kind: 'addon', id: 'HUB', key: 'addon.hub', domain: 'hub', provision: 'provision-hub-domain.mjs', method: 'provisionHubDomain'} as const;

/** Fixed operator policy. The signed package cannot choose a schema, role,
 * provisioner, or another add-on by claiming Hub's identifier in an app field.
 */
export function maintenancePackageProfile(kind: unknown, id: unknown) {
  if (kind === 'addon') return id === 'HUB' ? hub : null;
  if (kind !== 'app' || typeof id !== 'string' || !Object.hasOwn(applications, id)) return null;
  return applications[id as keyof typeof applications];
}
