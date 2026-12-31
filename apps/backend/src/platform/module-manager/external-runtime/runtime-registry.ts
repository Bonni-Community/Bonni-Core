import { drainAllAddonSandboxes } from './linux-sandbox.js';
type Disposer = () => Promise<void>;
const runtimes = new Map<symbol, { moduleKey: string; dispose: Disposer }>();
let sealed = false;

/** Includes unpublished loads as well as published runtimes. Shutdown must
 * prove their worker trees have ended before DB disconnect or supervisor ACK. */
export function trackExternalAddonRuntime(moduleKey: string, dispose: Disposer): Disposer {
  if (sealed) throw Object.assign(new Error('MODULE_ISOLATED_HOST_STOPPING'), { code: 'MODULE_ISOLATED_HOST_STOPPING' });
  const lease = Symbol(moduleKey);
  let pending: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (!runtimes.has(lease)) return Promise.resolve();
    if (pending) return pending;
    pending = Promise.resolve().then(dispose).then(() => { runtimes.delete(lease); }).finally(() => { pending = undefined; });
    return pending;
  };
  runtimes.set(lease, { moduleKey, dispose: close });
  return close;
}

export async function disposeExternalAddonRuntimes(): Promise<void> {
  sealed = true;
  const results = await Promise.allSettled([...runtimes.values()].map(runtime => runtime.dispose()));
  try { await drainAllAddonSandboxes(); } catch { throw Object.assign(new Error('MODULE_ISOLATED_DRAIN_UNVERIFIED'), { code: 'MODULE_ISOLATED_DRAIN_UNVERIFIED' }); }
  if (results.some(result => result.status === 'rejected') || runtimes.size > 0) {
    throw Object.assign(new Error('MODULE_ISOLATED_DRAIN_UNVERIFIED'), { code: 'MODULE_ISOLATED_DRAIN_UNVERIFIED' });
  }
}

export function externalAddonRuntimeCount(): number { return runtimes.size; }

/** Also retries a retained host that failed before route publication. */
export async function disposeExternalAddonModule(moduleKey: string): Promise<void> {
  const targets = [...runtimes.values()].filter(runtime => runtime.moduleKey === moduleKey);
  const results = await Promise.allSettled(targets.map(runtime => runtime.dispose()));
  if (results.some(result => result.status === 'rejected') || [...runtimes.values()].some(runtime => runtime.moduleKey === moduleKey)) {
    throw Object.assign(new Error('MODULE_ISOLATED_DRAIN_UNVERIFIED'), { code: 'MODULE_ISOLATED_DRAIN_UNVERIFIED' });
  }
}
