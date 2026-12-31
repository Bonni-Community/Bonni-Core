import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { getServerPrismaClient, normalizePrismaConnectionString } from '../../../core/database/prisma.js';
import { getDataDomainConnectionString } from '../../../core/database/data-domain-routing.js';
import { getDatabaseTargetConnectionString, getDatabaseWriteOrder } from '../../../core/database/database-routing.js';
import { assertCoreRuntimeBindings } from '../../../system/integrity/core-integrity-runtime-bindings.js';
import { isEmergencyAdministration } from './emergency-auth-context.js';
import { assertEmergencyAuthPrivileges, emergencyAuthError, emergencyAuthPrivileges, readEmergencyAuthDatabaseUrl,
  validateEmergencyAuthTarget } from '../../../../scripts/auth/emergency-auth-database.mjs';

const authenticationDatabase = new AsyncLocalStorage<{ client: PrismaClient; emergency: boolean }>();
type Entry = { url: string; client: PrismaClient; pool: pg.Pool };
let entry: Entry | undefined;
let initialization: Promise<Entry> | undefined;

function authoritativeCoreUrl(): string {
  const target = getDatabaseWriteOrder()[0];
  return getDataDomainConnectionString('core', target, getDatabaseTargetConnectionString(target));
}
async function close(value: Entry) {
  await Promise.allSettled([value.client.$disconnect(), value.pool.end()]);
}
async function emergencyClient(): Promise<Entry> {
  const url = await readEmergencyAuthDatabaseUrl();
  const target = validateEmergencyAuthTarget(authoritativeCoreUrl(), url);
  if (entry?.url === url) {
    await assertEmergencyAuthPrivileges(entry.pool, target.role);
    return entry;
  }
  if (entry) throw emergencyAuthError('EMERGENCY_AUTH_DATABASE_CONFIGURATION_CHANGED');
  if (initialization) {
    const pending = await initialization;
    if (pending.url !== url) throw emergencyAuthError('EMERGENCY_AUTH_DATABASE_CONFIGURATION_CHANGED');
    await assertEmergencyAuthPrivileges(pending.pool, target.role);
    return pending;
  }
  initialization = (async () => {
    assertCoreRuntimeBindings();
    const pool = new pg.Pool({ connectionString: normalizePrismaConnectionString(url),
      max: 2, connectionTimeoutMillis: 3000, idleTimeoutMillis: 10000,
      statement_timeout: 5000, application_name: 'bonni-emergency-auth' });
    // Error details may contain connection data. Only a fixed code crosses
    // the HTTP boundary; no connection details are written to logs here.
    pool.on('error', () => {});
    const client = new PrismaClient({ adapter: new PrismaPg(pool, { schema: 'core' }) });
    const created = { url, client, pool };
    try {
      await assertEmergencyAuthPrivileges(pool, target.role);
      entry = created;
      return created;
    } catch (error) { await close(created); throw error; }
  })();
  try { return await initialization; }
  finally { initialization = undefined; }
}

export function getAuthenticationDatabase(): PrismaClient | null {
  const bound = authenticationDatabase.getStore();
  if (bound && bound.emergency !== isEmergencyAdministration()) throw emergencyAuthError('EMERGENCY_AUTH_DATABASE_SCOPE_MISMATCH');
  return bound?.client ?? null;
}
export async function withAuthenticationDatabase<T>(work: () => Promise<T>): Promise<T> {
  if (getAuthenticationDatabase()) return work();
  const emergency = isEmergencyAdministration();
  let client: PrismaClient;
  if (emergency) {
    try { client = (await emergencyClient()).client; }
    catch { throw emergencyAuthError('EMERGENCY_AUTH_DATABASE_UNAVAILABLE'); }
  } else client = getServerPrismaClient('core');
  return authenticationDatabase.run({ client, emergency }, work);
}

/** Resolve on invocation, including previously captured model delegates. */
export function authenticationPrisma<T extends object>(fallbackClient: T): T {
  const proxies = new Map<PropertyKey, unknown>();
  const readableModels = new Set(Object.keys(emergencyAuthPrivileges).map(name => name[0].toLowerCase() + name.slice(1)));
  const readOperations = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy']);
  const resolve = (property: PropertyKey, operation?: PropertyKey) => {
    const bound = getAuthenticationDatabase();
    if (bound) return bound;
    if (isEmergencyAdministration()) {
      if (typeof property !== 'string' || !readableModels.has(property) || typeof operation !== 'string' || !readOperations.has(operation)) {
        throw emergencyAuthError('EMERGENCY_AUTH_DATABASE_NOT_BOUND');
      }
      // Current-user/MFA/diagnostic reads must remain available without writer
      // credentials, and must never consult the local fallback database.
      return getServerPrismaClient('core');
    }
    return fallbackClient;
  };
  const delegateFor = (property: PropertyKey) => {
    if (!proxies.has(property)) proxies.set(property, new Proxy({}, { get(_delegate, operation) {
      if (operation === 'then') return undefined;
      return (...args: unknown[]) => {
        const latest = resolve(property, operation), selected = Reflect.get(latest, property, latest) as object;
        const method: unknown = Reflect.get(selected, operation, selected);
        if (typeof method !== 'function') throw emergencyAuthError('EMERGENCY_AUTH_DATABASE_CLIENT_INVALID');
        return Reflect.apply(method, selected, args);
      };
    } }));
    return proxies.get(property);
  };
  return new Proxy(fallbackClient, {
    get(_target, property) {
      if (property === 'then') return undefined;
      if (isEmergencyAdministration() && !getAuthenticationDatabase()) {
        if (typeof property === 'string' && readableModels.has(property)) return delegateFor(property);
        // Defer denial to invocation so module-level method captures remain
        // usable when the actual request later has an explicit writer binding.
        return (...args: unknown[]) => {
          const current = resolve(property), method: unknown = Reflect.get(current, property, current);
          if (typeof method !== 'function') throw emergencyAuthError('EMERGENCY_AUTH_DATABASE_CLIENT_INVALID');
          return Reflect.apply(method, current, args);
        };
      }
      const active = resolve(property), value: unknown = Reflect.get(active, property, active);
      if (typeof value === 'function') return (...args: unknown[]) => {
        const current = resolve(property), method: unknown = Reflect.get(current, property, current);
        if (typeof method !== 'function') throw emergencyAuthError('EMERGENCY_AUTH_DATABASE_CLIENT_INVALID');
        return Reflect.apply(method, current, args);
      };
      if (value && typeof value === 'object') {
        return delegateFor(property);
      }
      return value;
    },
  });
}
export async function disposeEmergencyAuthenticationDatabase(): Promise<void> {
  const pending = initialization;
  if (pending) await pending.catch(() => undefined);
  const current = entry; entry = undefined;
  if (current) await close(current);
}
