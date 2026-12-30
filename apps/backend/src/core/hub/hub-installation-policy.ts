type ModuleState = {
  key: string; kind?: string; installed?: boolean; enabled?: boolean;
  manifestJson?: unknown; manifest?: unknown; dependsOn?: unknown; metadata?: unknown;
};

function record(value: unknown): Record<string, any> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : null;
}

/** A running application participates only through its declared Hub contract. */
export function usesHubProducts(module: ModuleState): boolean {
  const manifest = record(module.manifestJson) || record(module.manifest) || module;
  const declaration = record(record(manifest.metadata)?.hubProducts);
  return module.kind === "app"
    && Array.isArray(manifest.dependsOn) && manifest.dependsOn.includes("core.hub-products")
    && declaration?.contractVersion === "hub.products/v2"
    && Array.isArray(declaration.operations) && declaration.operations.length > 0;
}

/** Count installed Hub consumers, including disabled apps. Meeting, finance and other unrelated apps do not count. */
export function hubInstallationPolicy(modules: readonly ModuleState[], candidate?: ModuleState, manifests: readonly ModuleState[] = []) {
  const contracts = new Map(manifests.map(manifest => [manifest.key, manifest]));
  const states = new Map(modules.map(module => {
    const manifest = contracts.get(module.key);
    const kind = manifest?.kind || module.kind;
    return [module.key, manifest ? { ...module, ...(kind ? { kind } : {}), manifestJson: manifest } : module];
  }));
  if (candidate) states.set(candidate.key, candidate);
  const appKeys = new Set([...states.values()]
    .filter(module => module.installed && usesHubProducts(module))
    .map(module => module.key));
  const hub = modules.find(module => module.key === "addon.hub");
  return Object.freeze({
    required: appKeys.size >= 2 || [...appKeys].some(key => {
      const row = states.get(key);
      const manifest = record(row?.manifestJson) || record(row?.manifest) || row;
      return record(record(manifest?.metadata)?.hubInventory)?.contractVersion === "hub.inventory/v1";
    }),
    appKeys: [...appKeys].sort(),
    installed: Boolean(hub?.installed),
    enabled: Boolean(hub?.installed && hub.enabled),
  });
}

export function hubRemovalBlock(key: string, modules: readonly ModuleState[], manifests: readonly ModuleState[] = []) {
  const policy = hubInstallationPolicy(modules, undefined, manifests);
  return key === "addon.hub" && policy.required
    ? { ok: false as const, error: policy.appKeys.length > 1 ? "HUB_REQUIRED_FOR_MULTIPLE_APPS" : "HUB_REQUIRED_FOR_INVENTORY", key,
      message: "Das gemeinsame Lager benötigt Hub. Solange eine Lager-App installiert ist, bleibt Hub aktiv.", appKeys: policy.appKeys }
    : null;
}

/** Serialize admitted registry changes and synchronously close admission on shutdown. */
export function createModuleLifecycleQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  let sealed = false;
  const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
    if (sealed) return Promise.reject(Object.assign(new Error("MODULE_LIFECYCLE_STOPPING"), { code: "MODULE_LIFECYCLE_STOPPING" }));
    const current = tail.then(operation);
    tail = current.catch(() => undefined);
    return current;
  };
  return Object.assign(enqueue, {
    seal(): Promise<void> {
      sealed = true;
      return tail.then(() => undefined);
    },
  });
}
