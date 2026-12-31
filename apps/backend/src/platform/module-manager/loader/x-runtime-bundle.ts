import * as nodeModule from "node:module";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { ModuleManifestSummary } from "../types.js";
import { assertFirstPartyExecutionImage, type FirstPartyExecutionImage } from '../security/first-party-execution-image.js';
import { getVerifiedModuleExecutionBinding, type ModuleExecutionAuthorization } from '../security/module-execution-policy.js';

// The published closed-entry convention is deliberately limited to these two
// packages. Native/dependency-rich entries still use ordinary restart semantics.
const locations = new Map([
  ["app.stueberlapp", new Set(["app/stueberlapp"])],
  ["addon.gourmet", new Set(["addons/gourmet", "add-on/gourmet", "addon/gourmet"])],
]);
const disposed = new Map<string, { sourcePath: string; backendEntry: string; image: FirstPartyExecutionImage }>();
const restartRequired = new Set<string>(), usedAuthorities = new WeakSet<object>();
const guardedImages = new WeakSet<object>();
const fail = (code: string): never => { throw Object.assign(new Error(code), { code }); };
export const hasDisposedBundle = (key: string) => disposed.has(key) && !restartRequired.has(key);
export const isRuntimeBundleRestartRequired = (key: string) => restartRequired.has(key);
const closedBuiltins = new Set(['assert', 'assert/strict', 'buffer', 'crypto', 'events', 'fs', 'fs/promises',
  'os', 'path', 'path/posix', 'path/win32', 'perf_hooks', 'stream', 'stream/promises', 'stream/consumers',
  'stream/web', 'string_decoder', 'timers', 'timers/promises', 'url', 'util', 'util/types', 'zlib']);
const allowedImport = (value: string) => value === '@bonni/core-http' || nodeModule.isBuiltin(value)
  && closedBuiltins.has(value.replace(/^node:/, ''));

/** A conservative recognizer, not a general JS parser. Ambiguous syntax,
 * dynamic evaluators, require graphs, template/regex literals and computed
 * imports never receive hot-replacement authority. Node still parses and the
 * immutable-image resolve guard still enforces every actual module import. */
export function isClosedRuntimeBundleSource(source: string): boolean {
  if (source.length > 32 * 1024 * 1024) return false;
  const tokens: Array<{ value: string; string?: boolean }> = [];
  for (let i = 0; i < source.length;) {
    const c = source[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (source.startsWith('//', i)) { const offset = source.slice(i + 2).search(/[\r\n\u2028\u2029]/); i = offset < 0 ? source.length : i + 3 + offset; continue; }
    if (source.startsWith('/*', i)) { const end = source.indexOf('*/', i + 2); if (end < 0) return false; i = end + 2; continue; }
    if (c === '"' || c === "'") {
      let value = '', escaped = false, closed = false; i++;
      for (; i < source.length; i++) {
        if (source[i] === c) { closed = true; i++; break; }
        if (source[i] === '\\') { escaped = true; value += source[i] + (source[++i] || ''); }
        else if (source[i] === '\n' || source[i] === '\r') return false;
        else value += source[i];
      }
      if (!closed) return false;
      tokens.push({ value: escaped ? '\0' : value, string: true });
    } else if (/[A-Za-z_$]/.test(c)) {
      const start = i++; while (i < source.length && /[A-Za-z0-9_$]/.test(source[i]!)) i++;
      const value = source.slice(start, i);
      if (/^(?:require|__require|createRequire|eval|Function|constructor|__proto__|process|global|globalThis|Reflect|Object)$/.test(value)) return false;
      tokens.push({ value });
    } else {
      if (c === '`' || c === '/' || c === '\\' || c === '[' || c === ']' || c.charCodeAt(0) > 127) return false;
      tokens.push({ value: c }); i++;
    }
    if (tokens.length > 500000) return false;
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!; if (token.string) continue;
    if (token.value === 'from' && tokens[i + 1]?.string && !allowedImport(tokens[i + 1]!.value)) return false;
    if (token.value !== 'import') continue;
    const next = tokens[i + 1]; if (!next || next.value === '(' || next.value === '.') return false;
    if (next.string) { if (!allowedImport(next.value)) return false; continue; }
    let found = false;
    for (let j = i + 1; j < tokens.length; j++) {
      const part = tokens[j]!;
      if (part.value === 'from' && tokens[j + 1]?.string) { found = allowedImport(tokens[j + 1]!.value); break; }
      if (part.string || !/^(?:[A-Za-z_$][A-Za-z0-9_$]*|[{},*])$/.test(part.value)) break;
    }
    if (!found) return false;
  }
  return true;
}

/** Both inputs must be genuinely issued by the normal verifier/image producer.
 * Mutable installed paths are used only as logical identities, never imported. */
export async function bindRuntimeBundle(
  key: string, manifest: ModuleManifestSummary | null,
  resolved: { installPath: string; backendEntry: string; entryPath: string }, hash: string,
  image: FirstPartyExecutionImage, authorization: ModuleExecutionAuthorization,
) {
  assertFirstPartyExecutionImage(image);
  const binding = getVerifiedModuleExecutionBinding(authorization);
  if (!manifest) return fail('MODULE_RUNTIME_BUNDLE_IMAGE_MISMATCH');
  if (authorization.execution !== 'first-party' || authorization.moduleKey !== key || image.moduleKey !== key
    || authorization.version !== image.version || manifest?.version !== image.version
    || authorization.treeSha256 !== image.treeSha256 || binding.sourcePath !== image.sourcePath
    || authorization.backendEntry !== resolved.backendEntry || image.entryPath !== image.resolveFile(resolved.backendEntry))
    fail('MODULE_RUNTIME_BUNDLE_IMAGE_MISMATCH');
  if (restartRequired.has(key)) fail('MODULE_RUNTIME_RESTART_REQUIRED');
  const previous = disposed.get(key);
  if (!locations.get(key)?.has(resolved.installPath) || manifest.metadata?.coreLine !== 'x'
    || manifest.key !== key || manifest.kind !== key.split('.')[0] || resolved.installPath !== manifest.sourcePath
    || image.sourcePath !== resolved.installPath || manifest.backend?.entry !== 'backend/dist/registerFeatureModule.js'
    || typeof nodeModule.registerHooks !== 'function') {
    if (previous) fail('MODULE_RUNTIME_RESTART_REQUIRED');
    return undefined;
  }
  if (previous && (previous.sourcePath !== image.sourcePath || previous.backendEntry !== resolved.backendEntry)) fail('MODULE_RUNTIME_RESTART_REQUIRED');
  const code = await readFile(image.entryPath!);
  if (createHash('sha256').update(code).digest('hex') !== hash) fail('MODULE_RUNTIME_BUNDLE_IMAGE_MISMATCH');
  if (!isClosedRuntimeBundleSource(code.toString('utf8'))) {
    if (previous) fail('MODULE_RUNTIME_SINGLE_FILE_REQUIRED:' + key);
    return undefined;
  }
  if (usedAuthorities.has(authorization)) fail('MODULE_RUNTIME_BUNDLE_AUTHORITY_REUSED');
  usedAuthorities.add(authorization);
  const entry = pathToFileURL(image.entryPath!).href, url = entry + '?bonni=' + hash;
  if (!guardedImages.has(image)) {
    // Retain this guard for the image's process lifetime, just like its ESM
    // cache. A stale closure cannot import a new sibling after deactivation.
    nodeModule.registerHooks({ resolve(specifier, context, next) {
      if (context.parentURL !== url && context.parentURL !== entry) return next(specifier, context);
      if (!allowedImport(specifier)) return fail('MODULE_RUNTIME_SINGLE_FILE_REQUIRED:' + key);
      return specifier === '@bonni/core-http' ? next(specifier, { ...context, parentURL: import.meta.url }) : next(specifier, context);
    } });
    guardedImages.add(image);
  }
  let closed = false, published = false, native = false;
  return {
    url,
    published() { if (closed || published) fail('MODULE_RUNTIME_BUNDLE_AUTHORITY_REUSED'); published = true; disposed.delete(key); },
    nativeRegistered() { native = true; },
    close(state?: 'disposed' | 'restart') {
      if (closed) return; closed = true;
      if (state === 'disposed' && published && !native) disposed.set(key, { sourcePath: image.sourcePath, backendEntry: resolved.backendEntry, image });
      if (state === 'restart' || state === 'disposed' && native) { disposed.delete(key); restartRequired.add(key); }
    },
  };
}
