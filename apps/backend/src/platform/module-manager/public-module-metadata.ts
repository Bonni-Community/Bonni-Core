import { getAuthorizedModuleFrontend } from './frontend/external-frontend-policy.js';
import type { ModuleManifestFrontend, ModuleManifestSummary } from './types.js';

type RecordValue = Record<string, unknown>;
type Binding = Readonly<{ key: string; version: string; sourcePath: string }>;
type Context = Readonly<{ binding: Binding | null; blocked: boolean }>;
const unbound: Context = { binding: null, blocked: false };
function record(value: unknown): value is RecordValue {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
}
function contextFor(value: RecordValue, parent: Context): Context {
  if (parent.blocked) return parent;
  if (typeof value.key !== 'string' || typeof value.version !== 'string') return parent;
  const inherited = parent.binding;
  if (inherited && (value.key !== inherited.key || value.version !== inherited.version
    || Object.hasOwn(value, 'sourcePath') && value.sourcePath !== inherited.sourcePath)) return { binding: null, blocked: true };
  const sourcePath = Object.hasOwn(value, 'sourcePath') ? value.sourcePath : inherited?.sourcePath;
  if (typeof sourcePath !== 'string' || !sourcePath) return { binding: null, blocked: true };
  return { binding: { key: value.key, version: value.version, sourcePath }, blocked: false };
}
function authorized(value: unknown, context: Context): ModuleManifestFrontend | null {
  if (!record(value) || context.blocked || !context.binding) return null;
  const own = contextFor(value, context);
  if (own.blocked || !own.binding || !record(value.frontend)) return null;
  // The host publication owns this exact key/version/sourcePath tuple. A raw
  // database installed/enabled flag or a nested foreign manifest cannot grant it.
  try { return getAuthorizedModuleFrontend({ ...value, ...own.binding } as ModuleManifestSummary); }
  catch { return null; }
}
const frontendAliases = ['runtimeEntry', 'runtimeUrl', 'publicEntry', 'memberEntry', 'mountPath', 'integration', 'transport'] as const;
/** Output-only transformation. Internal discovery/registry/install records
 * retain their raw declarations for package verification and lifecycle work. */
export function sanitizeModulePublicMetadata<T>(value: T): T {
  const ancestors = new Set<object>();
  function visit(input: unknown, parent: Context, depth: number): unknown {
    if (depth > 64 || input && typeof input === 'object' && ancestors.has(input)) return null;
    if (!Array.isArray(input) && !record(input)) return input;
    ancestors.add(input);
    try {
      if (Array.isArray(input)) return input.map(child => visit(child, parent, depth + 1));
      const context = contextFor(input, parent), copy: RecordValue = {};
      const set = (key: string, child: unknown) => Object.defineProperty(copy, key, { value: child, enumerable: true, writable: true, configurable: true });
      const candidate = record(input.frontend) ? input : record(input.manifestJson) ? input.manifestJson : input.manifest;
      const frontend = authorized(candidate, context);
      for (const [key, child] of Object.entries(input)) {
        if (key === 'frontend') set(key, authorized(input, context));
        else if (key === 'frontendEntry') set(key, frontend?.runtimeEntry ?? frontend?.entry ?? null);
        else if (typeof input.key === 'string' && typeof input.version === 'string' && frontendAliases.includes(key as typeof frontendAliases[number])) {
          set(key, frontend ? (frontend as RecordValue)[key] ?? null : null);
        } else if ((key === 'manifest' || key === 'manifestJson') && !record(child)) set(key, null);
        else set(key, visit(child, context, depth + 1));
      }
      return copy;
    } finally { ancestors.delete(input); }
  }
  return visit(value, unbound, 0) as T;
}
