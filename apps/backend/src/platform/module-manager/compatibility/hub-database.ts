import type {ModuleManifestSummary} from '../types.js';

export const HUB_DATABASE_DELEGATES = Object.freeze([
  'inventoryRecord', 'mutation', 'product', 'productComponent', 'stockItem', 'treeRecord',
]);

/** A Hub certificate grants only the Hub data-domain contract, not arbitrary
 * application models or access to a Core delegate.
 */
export function isHubDatabase(module: ModuleManifestSummary): boolean {
  const data = module.metadata?.database;
  return module.key === 'addon.hub' && module.kind === 'addon' && data?.mode === 'scoped-v1'
    && data.domain === 'hub' && Array.isArray(data.delegates)
    && data.delegates.length === HUB_DATABASE_DELEGATES.length
    && [...data.delegates].sort().every((name, index) => name === HUB_DATABASE_DELEGATES[index])
    && !data.coreDelegates?.length && !data.appDelegates?.length;
}

