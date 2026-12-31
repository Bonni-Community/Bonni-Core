import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

/** Module paths are portable POSIX package paths, never URLs. Preserve one
 * optional './' prefix used by normal package entries, but no traversal or
 * platform/URL aliases. This is containment, not provenance or isolation. */
export function isModulePackageRelativePath(value: unknown): value is string {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f\\%?#:<>"|*]/u.test(value)) return false;
  const candidate = value.trim();
  if (!candidate || candidate.length > 512 || path.posix.isAbsolute(candidate) || path.win32.isAbsolute(candidate)) return false;
  const relative = candidate.startsWith('./') ? candidate.slice(2) : candidate;
  return relative.split('/').every(part => Boolean(part) && part !== '.' && part !== '..'
    && part === part.normalize('NFC') && part === part.trim() && !part.endsWith('.')
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));
}

export type ContainedRuntimeModuleEntry = { backendEntry: string; installPath: string; entryPath: string };
type InstalledEntry = { sourcePath?: string | null; installPath?: string | null; backendEntry?: string | null };
type ManifestEntry = { sourcePath?: string; backend?: { entry?: string } };
function fail(code: string): never { throw Object.assign(new Error(code), { code }); }
function below(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
function candidates(values: Array<string | null | undefined>) {
  const selected: string[] = [];
  for (const value of values) {
    if (value === undefined || value === null || value === '') continue;
    if (!isModulePackageRelativePath(value)) fail('MODULE_PACKAGE_PATH_INVALID');
    const candidate = value.trim();
    if (!selected.includes(candidate)) selected.push(candidate);
  }
  return selected;
}
function inspect(root: string, relative: string, kind: 'directory' | 'file'): string | null {
  const parts = relative.startsWith('./') ? relative.slice(2).split('/') : relative.split('/');
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    let state;
    try { state = lstatSync(current); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; fail('MODULE_RUNTIME_ENTRY_UNSAFE'); }
    if (state.isSymbolicLink()) fail('MODULE_RUNTIME_ENTRY_UNSAFE');
    const last = index === parts.length - 1;
    if (!last || kind === 'directory') { if (!state.isDirectory()) fail('MODULE_RUNTIME_ENTRY_UNSAFE'); }
    else if (!state.isFile() || state.nlink !== 1) fail('MODULE_RUNTIME_ENTRY_UNSAFE');
  }
  let actual: string;
  try { actual = realpathSync(current); } catch { fail('MODULE_RUNTIME_ENTRY_UNSAFE'); }
  if (!below(root, actual) || actual !== current) fail('MODULE_RUNTIME_ENTRY_UNSAFE');
  return actual;
}

/** Filesystem-only resolver: no manifest evaluation, database or executable
 * import occurs here. Missing safe paths may use the established registry
 * fallback; malformed or redirected paths never fall back silently. */
export function resolveContainedRuntimeModuleEntry(module: InstalledEntry, manifest: ManifestEntry | null, root: string): ContainedRuntimeModuleEntry | null {
  const installPaths = candidates([manifest?.sourcePath, module.sourcePath, module.installPath]);
  const backendEntries = candidates([manifest?.backend?.entry, module.backendEntry]);
  if (!installPaths.length || !backendEntries.length) return null;
  let realRoot: string;
  try { realRoot = realpathSync(root); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; fail('MODULE_RUNTIME_ENTRY_UNSAFE'); }
  if (!lstatSync(realRoot).isDirectory()) fail('MODULE_RUNTIME_ENTRY_UNSAFE');
  for (const installPath of installPaths) {
    const packageRoot = inspect(realRoot, installPath, 'directory');
    if (!packageRoot) continue;
    for (const backendEntry of backendEntries) {
      const entryPath = inspect(packageRoot, backendEntry, 'file');
      if (entryPath) return { backendEntry, installPath, entryPath };
    }
  }
  return null;
}
