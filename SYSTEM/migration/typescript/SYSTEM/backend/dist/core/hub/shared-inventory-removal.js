import { getPrismaClient } from '../database/prisma.js';
import { hubRemovalBlock } from './hub-installation-policy.js';
export async function sharedInventoryRemovalBlock(key, modules, manifests = []) {
    const installedRule = hubRemovalBlock(key, modules, manifests);
    if (installedRule || key !== 'addon.hub')
        return installedRule;
    const setting = await getPrismaClient().systemSetting.findUnique({ where: { key: 'bonni.hub.inventory-mode.v1' } });
    if (!setting?.value?.everShared)
        return null;
    return { ok: false, error: 'HUB_SHARED_STOCK_EXPORT_REQUIRED', key, message: 'Der gemeinsame Lagerbestand liegt in Hub. Vor dem Entfernen ist ein bestätigter Rücktransfer erforderlich.' };
}
