import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isModulePackageRelativePath } from '../module-entry-containment.js';
import type { ModuleManifestSummary } from '../types.js';

export type ModuleFrontendState = Readonly<{
  key: string; version: string; sourcePath: string; execution: 'first-party' | 'external-isolated'; snapshotRoot?: string;
}>;
const states = new Map<string, ModuleFrontendState>();
const subscribers = new WeakMap<ModuleFrontendState, Set<() => void>>();
function revoked(state: ModuleFrontendState) {
  const callbacks = subscribers.get(state);
  subscribers.delete(state);
  for (const callback of callbacks ?? []) { try { callback(); } catch { /* Continue revoking every response. */ } }
}
/** Host-only publication after verified package authorization. No manifest may
 * manufacture execution authority or redirect its own static snapshot. */
export function publishModuleFrontendState(input: ModuleFrontendState): () => void {
  if (!/^(?:app|addon|plugin|bridge)\.[a-z0-9][a-z0-9.-]{0,90}$/.test(input.key) || input.key.includes('..')
    || !input.version || input.version.length > 100 || !isModulePackageRelativePath(input.sourcePath)
    || !['first-party', 'external-isolated'].includes(input.execution)) throw new Error('MODULE_FRONTEND_STATE_INVALID');
  if (input.execution === 'external-isolated') {
    if (!input.snapshotRoot || !path.isAbsolute(input.snapshotRoot) || realpathSync(input.snapshotRoot) !== input.snapshotRoot) throw new Error('MODULE_FRONTEND_SNAPSHOT_REQUIRED');
    const info = lstatSync(input.snapshotRoot);
    if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o222)) throw new Error('MODULE_FRONTEND_SNAPSHOT_REQUIRED');
  }
  const state = Object.freeze({ key: input.key, version: input.version, sourcePath: input.sourcePath,
    execution: input.execution, ...(input.execution === 'external-isolated' ? { snapshotRoot: input.snapshotRoot! } : {}) });
  const previous = states.get(input.key);
  states.set(input.key, state);
  if (previous) revoked(previous);
  return () => { if (states.get(input.key) === state) { states.delete(input.key); revoked(state); } };
}
export function getModuleFrontendState(key: string): ModuleFrontendState | null { return states.get(key) ?? null; }
export function moduleFrontendStateMatches(state: ModuleFrontendState | null, manifest: Pick<ModuleManifestSummary, 'key' | 'version' | 'sourcePath'>): state is ModuleFrontendState {
  return Boolean(state && state.key === manifest.key && state.version === manifest.version && state.sourcePath === manifest.sourcePath);
}
/** Revoke pending static filesystem work and streaming responses synchronously. */
export function subscribeModuleFrontendRevocation(state: ModuleFrontendState, callback: () => void): () => void {
  if (states.get(state.key) !== state) { callback(); return () => {}; }
  let callbacks = subscribers.get(state);
  if (!callbacks) { callbacks = new Set(); subscribers.set(state, callbacks); }
  callbacks.add(callback);
  return () => { callbacks?.delete(callback); };
}
