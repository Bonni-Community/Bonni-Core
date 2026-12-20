import { describeTerminalAccountIdentity } from '../../platform/auth/terminal-accounts/terminal-account-declaration.js';
const allowed = new Set(['hub.products.read', 'hub.products.write', 'hub.stock.read', 'hub.stock.write']);
export function inventoryProfileGrants(m, key) { const d = m.metadata?.hubInventory; if (d?.contractVersion !== 'hub.inventory/v1')
    return []; const grants = d.profilePermissions?.[key]; if (!Array.isArray(grants))
    return []; const requested = Array.isArray(m.permissions?.requires) ? m.permissions.requires : []; return [...new Set(grants)].filter(p => (allowed.has(p) || p === 'hub.stock.reserve' && m.key === 'app.worksapp') && requested.includes(p)); }
export async function syncInventoryProfileGrants(database, m) { if (!m.metadata?.hubInventory)
    return; for (const profile of m.metadata?.accessProfiles || []) {
    const grants = inventoryProfileGrants(m, profile.key);
    if (!grants.length)
        continue;
    const roleKey = profile.usage === 'technical' ? describeTerminalAccountIdentity(m.key, profile.key).roleKey : `access:app:${m.key.toLowerCase().replace(/[^a-z0-9]+/g, '-')}:${profile.key}`;
    const role = await database.role.findUnique({ where: { key: roleKey } });
    if (!role)
        continue;
    for (const key of grants) {
        const permission = await database.permission.upsert({ where: { key }, create: { key, label: key }, update: {} });
        await database.rolePermission.upsert({ where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } }, create: { roleId: role.id, permissionId: permission.id }, update: {} });
    }
} }
