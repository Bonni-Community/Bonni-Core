import { listModulePackages } from "../install/index.js";
import { sanitizeModulePublicMetadata } from '../public-module-metadata.js';

export async function getInstallationSummary() {
  const packages = sanitizeModulePublicMetadata(await listModulePackages());
  return {
    ok: true,
    total: packages.length,
    installed: packages.filter((item: any) => item.installed).length,
    enabled: packages.filter((item: any) => item.enabled).length,
    items: packages,
  };
}

export async function listInstallationStates() {
  return sanitizeModulePublicMetadata(await listModulePackages());
}

export async function listMarketplaceItems() {
  return sanitizeModulePublicMetadata(await listModulePackages());
}
