const ID = /^[A-Z][A-Z0-9._-]{1,63}$/;

// Package kind is part of the server-verified release, not inferred from its name.
export function distributionPackageIdentity(item) {
  if (!item || typeof item !== 'object') return null;
  const kind = item.moduleKind ?? 'app';
  if (kind === 'addon') {
    if (item.appId !== undefined || typeof item.addonId !== 'string' || !ID.test(item.addonId)) return null;
    const key = `addon.${item.addonId.toLowerCase()}`;
    if (item.moduleKey !== key) return null;
    return { kind, id: item.addonId, key };
  }
  if (kind !== 'app' || item.addonId !== undefined || typeof item.appId !== 'string' || !ID.test(item.appId)) return null;
  const key = `app.${item.appId.toLowerCase()}`;
  if (item.moduleKey !== undefined && item.moduleKey !== key) return null;
  return { kind, id: item.appId, key };
}

export function distributionInstallRequest(item, source, acceptDevRisk) {
  const identity = distributionPackageIdentity(item);
  if (!identity || !['offline', 'online'].includes(source)) throw new Error('Das geprüfte Paket hat keine gültige Installationskennung.');
  return {
    source,
    acceptDevRisk,
    ...(identity.kind === 'addon' ? { moduleKind: 'addon', addonId: identity.id } : { appId: identity.id }),
    version: item.version,
    filename: item.filename,
    sha256: item.sha256,
  };
}
