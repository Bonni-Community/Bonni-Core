// Load dotenv and validate engine paths before evaluating Prisma's runtime.
import { env } from "../config/env.js";
import { assertCoreRuntimeBindings } from "../../system/integrity/core-integrity-runtime-bindings.js";
import "dotenv/config";
import { randomUUID, createHash } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg, { type Pool as PgPool } from "pg";
import { assertMirrorJournal, drainMirrorJournal, MirrorError, type MirrorResult } from './mirror-journal.js';
import { isEmergencyAdministration } from '../../platform/auth/emergency-admin/emergency-auth-context.js';
import { assertEmergencyDatabaseWriteAllowed, emergencyDatabaseDenied, guardEmergencyDatabaseClient,
  isEmergencyDatabaseReadOperation } from './emergency-database-access.js';

import { getActiveDatabaseRole, type DatabaseRole } from "./database-context.js";
import { getDataDomainConnectionString } from "./data-domain-routing.js";
import {
  dataDomainAllowsJsonEmergency,
  dataDomainSchemas,
  type DataDomain,
} from "./data-domains.js";
import {
  getDatabaseReadOrder,
  getDatabaseRoutingStatus,
  getDatabaseTargetConnectionString,
  getDatabaseWriteOrder,
  isDatabaseConnectionFailure,
  recordDatabaseTargetFailure,
  recordDatabaseTargetSuccess,
  type DatabaseTarget,
} from "./database-routing.js";
import {
  acknowledgeJsonEmergencyWrite,
  enqueueJsonEmergencyWrite,
  getJsonEmergencyStatus,
  listJsonEmergencyWrites,
  markJsonEmergencyDatabaseRecovered,
  recordJsonEmergencyReplayFailure,
} from "./json-emergency-store.js";

const { Pool } = pg;

type PrismaClientEntry = {
  connectionString: string;
  pool: PgPool;
  client: PrismaClient;
};

const clients = new Map<string, PrismaClientEntry>();
const WRITE_OPERATIONS = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "delete",
  "deleteMany",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
]);
const MODEL_PROPERTIES = new Map(
  Prisma.dmmf.datamodel.models.map((model) => [
    `${model.name.charAt(0).toLowerCase()}${model.name.slice(1)}`,
    model,
  ]),
);
type DatabaseJsonNulls = Readonly<{ database: unknown; json: unknown }>;
const coreJsonNulls: DatabaseJsonNulls = Object.freeze({ database: Prisma.DbNull, json: Prisma.JsonNull });
const appClients = new Map<DataDomain, {constructor:any; models: typeof MODEL_PROPERTIES; jsonNulls: DatabaseJsonNulls}>();
export function getDataDomainJsonNulls(domain: DataDomain): DatabaseJsonNulls {
  return appClients.get(domain)?.jsonNulls || coreJsonNulls;
}
function modelsFor(domain:DataDomain) {return appClients.get(domain)?.models || MODEL_PROPERTIES;}
export function assertRessortDatabaseModels(models: readonly { name: string; dbName?: string | null; schema?: string | null }[]) {
  const model = models?.[0];
  if (!Array.isArray(models) || models.length !== 1 || model?.name !== "RessortRecord"
      || (model.dbName != null && model.dbName !== model.name)
      || (model.schema != null && model.schema !== "ressort")) {
    throw new Error("APP_DATABASE_DELEGATES_INVALID");
  }
}
export function assertHubDatabaseModels(models: readonly {name: string; dbName?: string | null; schema?: string | null}[]) {
  const expected = ['InventoryRecord', 'Mutation', 'Product', 'ProductComponent', 'StockItem', 'TreeRecord'];
  if (!Array.isArray(models) || models.length !== expected.length
      || models.map(model => model?.name).sort().some((name, index) => name !== expected[index])
      || models.some(model => model.dbName != null && model.dbName !== model.name
        || model.schema != null && model.schema !== 'hub')) throw new Error('APP_DATABASE_DELEGATES_INVALID');
}
export async function registerAppDatabaseClient(domain:DataDomain, constructor:any, models:any[], namespace?: { DbNull: unknown; JsonNull: unknown }) {
  if(!['stueberl','hocket','kontor','meet','pos','works','hub','gourmet','ressort'].includes(domain))throw new Error('APP_DATABASE_DOMAIN_DENIED');
  if (constructor && domain === 'hub') assertHubDatabaseModels(models);
  if (constructor && domain === 'ressort') assertRessortDatabaseModels(models);
  if (constructor && (!namespace?.DbNull || !namespace?.JsonNull)) throw new Error('APP_DATABASE_JSON_NULLS_REQUIRED');
  for(const [key,entry] of [...clients])if(key.endsWith(':'+domain)) {
    clients.delete(key);await Promise.allSettled([entry.client.$disconnect(),entry.pool.end()]);
  }
  if(constructor)appClients.set(domain,{constructor,models:new Map(models.map(m=>[m.name[0].toLowerCase()+m.name.slice(1),m])),jsonNulls:Object.freeze({database:namespace!.DbNull,json:namespace!.JsonNull})});
  else appClients.delete(domain);
  routedServerClients.delete(domain);
  for(const key of delegateProxies.keys())if(key.startsWith(domain+':'))delegateProxies.delete(key);
}
const delegateProxies = new Map<string, object>();
const routedServerClients = new Map<DataDomain, PrismaClient>();
const mirrorJobs = new Map<DataDomain, Promise<MirrorResult>>();
const mirrorStates = new Map<DataDomain, MirrorResult>();
let mirrorTimer: ReturnType<typeof setInterval> | null = null;
let mirrorStopping = false;
let jsonEmergencyReplayRunning = false;

function mirrorPool(target: DatabaseTarget, domain: DataDomain) {
  const url = getDataDomainConnectionString(domain, target, getDatabaseTargetConnectionString(target));
  return clientEntry(`server:${target}:${domain}`, url, domain).pool;
}

export function getDatabaseMirrorStatus() {
  return { strategy: 'transactional-row-journal', automaticFailover: false,
    domains: Object.fromEntries([...mirrorStates].map(([domain, status]) => [domain, { ...status }])) };
}

export async function waitForDatabaseMirrors() { await Promise.allSettled([...mirrorJobs.values()]); }

export function flushDatabaseMirror(domain: DataDomain): Promise<MirrorResult> {
  assertEmergencyDatabaseWriteAllowed();
  const running = mirrorJobs.get(domain);
  if (running) return running.then(status => status.error ? status : flushDatabaseMirror(domain));
  // Maintenance and shutdown must never compete with a database restore.
  if (mirrorStopping || getDatabaseRoutingStatus().maintenance) return Promise.resolve({ applied: 0, pending: -1, error: 'DATABASE_MIRROR_PAUSED' });
  const job = drainMirrorJournal(mirrorPool('normal', domain), mirrorPool('redundant', domain), dataDomainSchemas[domain])
    .catch((): MirrorResult => ({ applied: 0, pending: -1, error: 'DATABASE_MIRROR_SOURCE_UNAVAILABLE' }))
    .then(status => {
      const previous = mirrorStates.get(domain);
      mirrorStates.set(domain, status);
      if (status.error && previous?.error !== status.error) console.warn('[bonni-core] Datenbankübertragung wartet auf Wiederholung', { domain, code: status.error });
      return status;
    }).finally(() => mirrorJobs.delete(domain));
  mirrorJobs.set(domain, job);
  return job;
}

function scheduleMirror(domain: DataDomain) {
  if (isEmergencyAdministration()) return;
  if (mirrorStopping) return;
  if (!mirrorStates.has(domain)) mirrorStates.set(domain, { applied: 0, pending: -1, error: null });
  if (!mirrorTimer) {
    mirrorTimer = setInterval(() => {
      if (getDatabaseRoutingStatus().mode !== 'both') return;
      for (const known of mirrorStates.keys()) void flushDatabaseMirror(known).catch(() => undefined);
    }, 2_000);
    mirrorTimer.unref();
  }
}

async function routedTransaction(domain: DataDomain, work: unknown, options?: unknown) {
  if (isEmergencyAdministration()) {
    const client = getDatabaseTargetPrismaClient(getDatabaseReadOrder()[0], domain);
    return Reflect.apply(client.$transaction, client, [work, options]);
  }
  if (typeof work !== 'function') throw new MirrorError('DATABASE_ROUTED_TRANSACTION_CALLBACK_REQUIRED');
  const targets = getDatabaseWriteOrder(); const primary = targets[0];
  if (targets.length > 1) {
    scheduleMirror(domain);
    await assertMirrorJournal(mirrorPool(primary, domain), dataDomainSchemas[domain]);
  }
  // Never run the business callback a second time on another database.
  const client = getDatabaseTargetPrismaClient(primary, domain);
  const result = await client.$transaction(async transaction => {
    if (targets.length > 1) await transaction.$queryRawUnsafe('SELECT pg_advisory_xact_lock($1::int,hashtext($2::text))::text', 187345931, dataDomainSchemas[domain]);
    return work(transaction);
  }, options as Parameters<PrismaClient['$transaction']>[1]);
  if (targets.length > 1) await flushDatabaseMirror(domain);
  return result;
}

function localConnectionString() {
  if (!env.LOCAL_DATABASE_URL) {
    throw new Error("LOCAL_DATABASE_URL is not configured for the active database context.");
  }
  return env.LOCAL_DATABASE_URL;
}

export function normalizePrismaConnectionString(connectionString: string) {
  try {
    const parsed = new URL(connectionString);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== "postgres:" && protocol !== "postgresql:") return connectionString;

    const schema = parsed.searchParams.get("schema");
    if (schema) {
      const allowedSchemas = new Set(Object.values(dataDomainSchemas));
      if (!allowedSchemas.has(schema)) {
        throw new Error(`DATABASE_SCHEMA_INVALID:${schema}`);
      }

      // `schema` is a Prisma URL parameter. The pg driver used by the Prisma
      // adapter does not apply it to PostgreSQL sessions by itself. Passing a
      // startup option makes the selected schema effective before Prisma sends
      // its first query and prevents an unintended fallback to `public`.
      const existingOptions = parsed.searchParams.get("options")?.trim();
      const schemaOption = `-c search_path=${schema}`;
      parsed.searchParams.delete("schema");
      parsed.searchParams.set(
        "options",
        existingOptions ? `${existingOptions} ${schemaOption}` : schemaOption,
      );
    }

    // node-postgres does not fall back to a plain connection when a server
    // rejects TLS. In this application, "prefer" is the optional SSL mode;
    // "require" remains untouched for databases that must use TLS.
    if (parsed.searchParams.get("sslmode")?.toLowerCase() === "prefer") {
      parsed.searchParams.set("sslmode", "disable");
      parsed.searchParams.delete("uselibpqcompat");
    }

    return parsed.toString();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("DATABASE_SCHEMA_INVALID:")) {
      throw error;
    }
    // Keep non-URL connection strings unchanged and let node-postgres report
    // a useful configuration error when the connection is opened.
  }

  return connectionString;
}

export function prismaPgOptionsForDomain(domain: DataDomain) {
  return { schema: dataDomainSchemas[domain] } as const;
}

function createPrismaClient(
  connectionString: string,
  domain: DataDomain,
): PrismaClientEntry {
  assertCoreRuntimeBindings();
  const pool = new Pool({
    connectionString: normalizePrismaConnectionString(connectionString),
    connectionTimeoutMillis: 3_000,
  });
  pool.on('error', error => {
    console.warn('[bonni-core] Datenbankverbindung unterbrochen', { domain, code: (error as { code?: string }).code || 'DATABASE_CONNECTION_LOST' });
  });
  // `@prisma/adapter-pg` does not derive Prisma's logical schema reliably
  // from node-postgres pool options. The adapter requires its own explicit
  // schema option; without it Prisma falls back to `public` even when the
  // PostgreSQL role itself has the correct search_path.
  const adapter = new PrismaPg(pool, prismaPgOptionsForDomain(domain));
  const Constructor=appClients.get(domain)?.constructor || PrismaClient;
  const client = new Constructor({ adapter });
  return { connectionString, pool, client };
}

function clientEntry(key: string, connectionString: string, domain: DataDomain) {
  const existing = clients.get(key);
  if (existing?.connectionString === connectionString) return existing;

  if (existing) {
    clients.delete(key);
    void Promise.allSettled([existing.client.$disconnect(), existing.pool.end()]);
  }

  const created = createPrismaClient(connectionString, domain);
  clients.set(key, created);
  return created;
}

export function getDatabaseTargetPrismaClient(
  target: DatabaseTarget,
  domain: DataDomain = "core",
) {
  const connectionString = getDataDomainConnectionString(
    domain,
    target,
    getDatabaseTargetConnectionString(target),
  );
  return guardEmergencyDatabaseClient(clientEntry(`server:${target}:${domain}`, connectionString, domain).client,
    new Set(modelsFor(domain).keys()));
}

function getLocalPrismaClientEntry(domain: DataDomain = "core") {
  const connectionString = getDataDomainConnectionString(domain, "local", localConnectionString());
  return clientEntry(`local:${domain}`, connectionString, domain);
}

function targetDelegate(target: DatabaseTarget, domain: DataDomain, modelProperty: string) {
  const client = getDatabaseTargetPrismaClient(target, domain) as unknown as Record<string, unknown>;
  return Reflect.get(client, modelProperty, client) as Record<string, unknown>;
}

async function runDelegateOperation(
  target: DatabaseTarget,
  domain: DataDomain,
  modelProperty: string,
  operation: string,
  args: unknown[],
) {
  const delegate = targetDelegate(target, domain, modelProperty);
  const method = Reflect.get(delegate, operation, delegate);
  if (typeof method !== "function") {
    throw new Error(`PRISMA_OPERATION_NOT_AVAILABLE:${modelProperty}.${operation}`);
  }
  return Reflect.apply(method, delegate, args);
}

function generatedStringId(domain: DataDomain, modelProperty: string) {
  const model = modelsFor(domain).get(modelProperty);
  const id = model?.fields.find((field) => field.isId);
  const generated = id?.default && typeof id.default === "object"
    ? String((id.default as { name?: unknown }).name || "")
    : "";
  return id?.type === "String" && ["cuid", "uuid", "ulid"].includes(generated)
    ? id.name
    : null;
}

function mapObjectOrArray(value: unknown, mapper: (item: unknown) => unknown) {
  return Array.isArray(value) ? value.map(mapper) : mapper(value);
}

function prepareNestedRelationWrite(domain: DataDomain, modelProperty: string, value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const nested = { ...(value as Record<string, unknown>) };

  if ("create" in nested) {
    nested.create = mapObjectOrArray(
      nested.create,
      (item) => prepareWriteData(domain, modelProperty, item, true),
    );
  }
  if (nested.createMany && typeof nested.createMany === "object" && !Array.isArray(nested.createMany)) {
    const createMany = { ...(nested.createMany as Record<string, unknown>) };
    createMany.data = mapObjectOrArray(
      createMany.data,
      (item) => prepareWriteData(domain, modelProperty, item, true),
    );
    nested.createMany = createMany;
  }
  if ("connectOrCreate" in nested) {
    nested.connectOrCreate = mapObjectOrArray(nested.connectOrCreate, (item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const connectOrCreate = { ...(item as Record<string, unknown>) };
      connectOrCreate.create = prepareWriteData(domain, modelProperty, connectOrCreate.create, true);
      return connectOrCreate;
    });
  }
  if ("upsert" in nested) {
    nested.upsert = mapObjectOrArray(nested.upsert, (item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const upsert = { ...(item as Record<string, unknown>) };
      upsert.create = prepareWriteData(domain, modelProperty, upsert.create, true);
      upsert.update = prepareWriteData(domain, modelProperty, upsert.update, false);
      return upsert;
    });
  }
  if ("update" in nested) {
    nested.update = mapObjectOrArray(nested.update, (item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const update = { ...(item as Record<string, unknown>) };
      if ("data" in update) {
        update.data = prepareWriteData(domain, modelProperty, update.data, false);
        return update;
      }
      return prepareWriteData(domain, modelProperty, update, false);
    });
  }
  if ("updateMany" in nested) {
    nested.updateMany = mapObjectOrArray(nested.updateMany, (item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const updateMany = { ...(item as Record<string, unknown>) };
      updateMany.data = prepareWriteData(domain, modelProperty, updateMany.data, false);
      return updateMany;
    });
  }

  return nested;
}

function prepareWriteData(domain: DataDomain, modelProperty: string, data: unknown, injectId: boolean): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const model = modelsFor(domain).get(modelProperty);
  const row = { ...(data as Record<string, unknown>) };
  const idField = generatedStringId(domain, modelProperty);
  if (injectId && idField && !row[idField]) row[idField] = randomUUID();

  for (const field of model?.fields || []) {
    if (field.kind !== "object" || !(field.name in row)) continue;
    const relatedProperty = `${field.type.charAt(0).toLowerCase()}${field.type.slice(1)}`;
    row[field.name] = prepareNestedRelationWrite(domain, relatedProperty, row[field.name]);
  }
  return row;
}

function prepareMirroredWriteArgs(domain: DataDomain, modelProperty: string, operation: string, args: unknown[]) {
  if (!args.length || !args[0] || typeof args[0] !== "object") return args;
  const options = { ...(args[0] as Record<string, unknown>) };

  if (operation === "create") {
    options.data = prepareWriteData(domain, modelProperty, options.data, true);
  } else if (operation === "createMany" || operation === "createManyAndReturn") {
    options.data = Array.isArray(options.data)
      ? options.data.map((row) => prepareWriteData(domain, modelProperty, row, true))
      : prepareWriteData(domain, modelProperty, options.data, true);
  } else if (operation === "upsert") {
    options.create = prepareWriteData(domain, modelProperty, options.create, true);
    options.update = prepareWriteData(domain, modelProperty, options.update, false);
  } else if (operation === "update" || operation === "updateMany" || operation === "updateManyAndReturn") {
    options.data = prepareWriteData(domain, modelProperty, options.data, false);
  }

  return [options, ...args.slice(1)];
}

function reportDatabaseRecovered() {
  if (isEmergencyAdministration()) return;
  void markJsonEmergencyDatabaseRecovered().catch((error) => {
    console.warn("[bonni-core] JSON-Notlaufstatus konnte nicht aktualisiert werden", {
      code: (error as { code?: unknown } | null)?.code || "JSON_EMERGENCY_STATUS_UPDATE_FAILED",
    });
  });
}

function queuedWriteResult(operation: string, args: unknown[]) {
  const options = args[0] && typeof args[0] === "object"
    ? args[0] as Record<string, unknown>
    : {};
  const data = options.data;
  if (operation === "createMany") {
    return { count: Array.isArray(data) ? data.length : data ? 1 : 0 };
  }
  if (operation === "createManyAndReturn") {
    return Array.isArray(data) ? data : data ? [data] : [];
  }
  if (operation === "updateMany" || operation === "deleteMany") return { count: 0 };
  if (operation === "updateManyAndReturn") return [];
  if (operation === "delete") return options.where || {};
  if (operation === "upsert") {
    return {
      ...(options.where && typeof options.where === "object" ? options.where as object : {}),
      ...(options.create && typeof options.create === "object" ? options.create as object : {}),
    };
  }
  return {
    ...(options.where && typeof options.where === "object" ? options.where as object : {}),
    ...(data && typeof data === "object" ? data as object : {}),
  };
}

async function queueEmergencyWrite(
  domain: DataDomain,
  modelProperty: string,
  operation: string,
  args: unknown[],
  databaseError: unknown,
) {
  assertEmergencyDatabaseWriteAllowed();
  // Security capabilities, credential proofs and transactions are never safe
  // to acknowledge now and replay later. Their CAS/revision context is valid
  // only in the live database transaction which produced the request.
  if (
    modelProperty.startsWith("securityTwoFactor")
    || modelProperty.startsWith("contact")
    || modelProperty.startsWith("securityNfc")
    || modelProperty.startsWith("securityIdentity")
    || modelProperty.startsWith("securityPresence")
    || modelProperty === "securityMemberPresence"
    || modelProperty.startsWith("securityAccountRecovery")
    || (modelProperty === "$client" && operation === "$transaction")
  ) {
    throw databaseError;
  }
  const routing = getDatabaseRoutingStatus();
  if (
    !dataDomainAllowsJsonEmergency(domain)
    || !routing.jsonEmergency.enabled
    || !isDatabaseConnectionFailure(databaseError)
  ) {
    throw databaseError;
  }
  const queued = await enqueueJsonEmergencyWrite({
    dataDomain: domain,
    modelProperty,
    operation,
    args,
    databaseError,
  });
  console.warn("[bonni-core] Schreibvorgang verschlüsselt im JSON-Notlauf gespeichert", {
    model: modelProperty,
    operation,
    queueId: queued.id,
  });
  return modelProperty === "$client" ? 0 : queuedWriteResult(operation, args);
}

async function executeRead(
  domain: DataDomain,
  modelProperty: string,
  operation: string,
  args: unknown[],
) {
  if (isEmergencyAdministration() && !isEmergencyDatabaseReadOperation(operation)) throw emergencyDatabaseDenied();
  const targets = getDatabaseReadOrder();
  if (targets.length > 1) scheduleMirror(domain);
  let lastError: unknown;

  for (const target of targets) {
    try {
      const result = await runDelegateOperation(target, domain, modelProperty, operation, args);
      recordDatabaseTargetSuccess(target);
      reportDatabaseRecovered();
      return result;
    } catch (error) {
      recordDatabaseTargetFailure(target, `${modelProperty}.${operation}`, error);
      lastError = error;
      if (!isDatabaseConnectionFailure(error)) throw error;
      if (targets.length > 1) throw new MirrorError('DATABASE_MIRROR_FAILOVER_REQUIRES_VERIFICATION');
    }
  }

  throw lastError;
}

async function executeWrite(
  domain: DataDomain,
  modelProperty: string,
  operation: string,
  originalArgs: unknown[],
) {
  assertEmergencyDatabaseWriteAllowed();
  const targets = getDatabaseWriteOrder();
  const routing = getDatabaseRoutingStatus();
  const args = targets.length > 1 || routing.jsonEmergency.enabled
    ? prepareMirroredWriteArgs(domain, modelProperty, operation, originalArgs)
    : originalArgs;
  const primary = targets[0];

  if (targets.length > 1) {
    scheduleMirror(domain);
    await assertMirrorJournal(mirrorPool(primary, domain), dataDomainSchemas[domain]);
    const result = await runDelegateOperation(primary, domain, modelProperty, operation, args);
    recordDatabaseTargetSuccess(primary);
    await flushDatabaseMirror(domain);
    return result;
  }

  try {
    const result = await runDelegateOperation(primary, domain, modelProperty, operation, args);
    recordDatabaseTargetSuccess(primary);
    reportDatabaseRecovered();

    return result;
  } catch (error) {
    recordDatabaseTargetFailure(primary, `${modelProperty}.${operation}`, error);
    return queueEmergencyWrite(domain, modelProperty, operation, args, error);
  }
}

function delegateProxy(domain: DataDomain, modelProperty: string) {
  const cacheKey = `${domain}:${modelProperty}`;
  const cached = delegateProxies.get(cacheKey);
  if (cached) return cached;

  const proxy = new Proxy({}, {
    get(_target, operation) {
      if (typeof operation !== "string") return undefined;
      return (...args: unknown[]) => {
        if (isEmergencyAdministration()) {
          if (!isEmergencyDatabaseReadOperation(operation)) throw emergencyDatabaseDenied();
          // Keep the genuine lazy PrismaPromise/known-read provenance for
          // read-only array transactions. No mirror/recovery side effects.
          const delegate = targetDelegate(getDatabaseReadOrder()[0], domain, modelProperty);
          const method = Reflect.get(delegate, operation, delegate);
          if (typeof method !== 'function') throw emergencyDatabaseDenied();
          return Reflect.apply(method, delegate, args);
        }
        return WRITE_OPERATIONS.has(operation)
          ? executeWrite(domain, modelProperty, operation, args)
          : executeRead(domain, modelProperty, operation, args);
      };
    },
  });
  delegateProxies.set(cacheKey, proxy);
  return proxy;
}

async function executeClientRead(domain: DataDomain, property: string, args: unknown[]) {
  if (isEmergencyAdministration()) {
    const client = getDatabaseTargetPrismaClient(getDatabaseReadOrder()[0], domain);
    return Reflect.apply(Reflect.get(client, property, client), client, args);
  }
  const targets = getDatabaseReadOrder();
  if (targets.length > 1) {
    scheduleMirror(domain);
    await assertMirrorJournal(mirrorPool(targets[0], domain), dataDomainSchemas[domain]);
  }
  let lastError: unknown;
  for (const target of targets) {
    const client = getDatabaseTargetPrismaClient(target, domain) as unknown as Record<string, unknown>;
    const method = Reflect.get(client, property, client);
    try {
      const result = await Reflect.apply(method as (...values: unknown[]) => unknown, client, args);
      recordDatabaseTargetSuccess(target);
      if (targets.length > 1) await flushDatabaseMirror(domain);
      return result;
    } catch (error) {
      recordDatabaseTargetFailure(target, property, error);
      lastError = error;
      if (!isDatabaseConnectionFailure(error)) throw error;
      if (targets.length > 1) throw new MirrorError('DATABASE_MIRROR_FAILOVER_REQUIRES_VERIFICATION');
    }
  }
  throw lastError;
}

async function executeClientWrite(domain: DataDomain, property: string, args: unknown[]) {
  assertEmergencyDatabaseWriteAllowed();
  const targets = getDatabaseWriteOrder();
  const primary = targets[0];
  const primaryClient = getDatabaseTargetPrismaClient(primary, domain) as unknown as Record<string, unknown>;
  const primaryMethod = Reflect.get(primaryClient, property, primaryClient);
  let result: unknown;
  if (targets.length > 1) {
    scheduleMirror(domain);
    await assertMirrorJournal(mirrorPool(primary, domain), dataDomainSchemas[domain]);
    result = await Reflect.apply(primaryMethod as (...values: unknown[]) => unknown, primaryClient, args);
    await flushDatabaseMirror(domain);
    return result;
  }
  try {
    result = await Reflect.apply(primaryMethod as (...values: unknown[]) => unknown, primaryClient, args);
    recordDatabaseTargetSuccess(primary);
    reportDatabaseRecovered();
  } catch (error) {
    recordDatabaseTargetFailure(primary, property, error);
    return queueEmergencyWrite(domain, "$client", property, args, error);
  }

  return result;
}

async function replayJsonEmergencyWritesUnlocked(target: DatabaseTarget) {
  const routing = getDatabaseRoutingStatus();
  if (routing.maintenance) {
    throw Object.assign(new Error("DATABASE_FULL_SYNC_IN_PROGRESS"), {
      statusCode: 423,
      code: "DATABASE_FULL_SYNC_IN_PROGRESS",
    });
  }
  if (!routing.configured[target]) {
    throw Object.assign(new Error(`${target.toUpperCase()}_DATABASE_NOT_CONFIGURED`), {
      statusCode: 409,
    });
  }

  const entries = await listJsonEmergencyWrites();
  let replayed = 0;
  let recoveryMarked = false;

  for (const entry of entries) {
    const domain = entry.dataDomain || "core";
    try {
      if (entry.modelProperty === "$client") {
        if (entry.operation !== "$executeRaw" && entry.operation !== "$executeRawUnsafe") {
          throw new Error(`JSON_EMERGENCY_OPERATION_NOT_ALLOWED:${entry.operation}`);
        }
        const client = getDatabaseTargetPrismaClient(target, domain) as unknown as Record<string, unknown>;
        const method = Reflect.get(client, entry.operation, client);
        if (typeof method !== "function") {
          throw new Error(`PRISMA_OPERATION_NOT_AVAILABLE:${entry.operation}`);
        }
        await Reflect.apply(method, client, entry.args);
      } else {
        if (!WRITE_OPERATIONS.has(entry.operation) || !modelsFor(domain).has(entry.modelProperty)) {
          throw new Error(
            `JSON_EMERGENCY_OPERATION_NOT_ALLOWED:${entry.modelProperty}.${entry.operation}`,
          );
        }
        await runDelegateOperation(target, domain, entry.modelProperty, entry.operation, entry.args);
      }

      recordDatabaseTargetSuccess(target);
      if (!recoveryMarked) {
        await markJsonEmergencyDatabaseRecovered();
        recoveryMarked = true;
      }
      await acknowledgeJsonEmergencyWrite(entry.id, target);
      replayed += 1;
    } catch (error) {
      recordDatabaseTargetFailure(
        target,
        `jsonEmergency.${entry.modelProperty}.${entry.operation}`,
        error,
      );
      const status = await recordJsonEmergencyReplayFailure(entry.id, target, error);
      return {
        ok: false,
        target,
        replayed,
        failedEntryId: entry.id,
        remaining: status.pendingCount,
        status,
      };
    }
  }

  const status = await getJsonEmergencyStatus();
  return {
    ok: true,
    target,
    replayed,
    remaining: status.pendingCount,
    status,
  };
}

export async function replayJsonEmergencyWrites(target: DatabaseTarget) {
  assertEmergencyDatabaseWriteAllowed();
  if (jsonEmergencyReplayRunning) {
    throw Object.assign(new Error("JSON_EMERGENCY_REPLAY_ALREADY_RUNNING"), {
      statusCode: 409,
      code: "JSON_EMERGENCY_REPLAY_ALREADY_RUNNING",
    });
  }
  jsonEmergencyReplayRunning = true;
  try {
    return await replayJsonEmergencyWritesUnlocked(target);
  } finally {
    jsonEmergencyReplayRunning = false;
  }
}

function routedServerClient(domain: DataDomain) {
  const existing = routedServerClients.get(domain);
  if (existing) return existing;

  const routed = new Proxy({} as PrismaClient, {
    get(_target, property) {
      if (typeof property !== "string") return undefined;
      if (property === '$transaction') return (work: unknown, options?: unknown) => routedTransaction(domain, work, options);
      if (modelsFor(domain).has(property)) return delegateProxy(domain, property);
      if (property === "$queryRaw" || property === "$queryRawUnsafe") {
        return (...args: unknown[]) => executeClientRead(domain, property, args);
      }
      if (property === "$executeRaw" || property === "$executeRawUnsafe") {
        return (...args: unknown[]) => executeClientWrite(domain, property, args);
      }

      const primary = getDatabaseReadOrder()[0];
      const client = getDatabaseTargetPrismaClient(primary, domain) as unknown as Record<string, unknown>;
      const value = Reflect.get(client, property, client);
      return typeof value === "function" ? value.bind(client) : value;
    },
  });
  routedServerClients.set(domain, routed);
  return routed;
}

export function getPrismaClient(
  role: DatabaseRole = getActiveDatabaseRole(),
  domain: DataDomain = "core",
) {
  return role === "local" ? guardEmergencyDatabaseClient(getLocalPrismaClientEntry(domain).client, new Set(modelsFor(domain).keys())) : routedServerClient(domain);
}

export function getDataDomainPrismaClient(domain: DataDomain) {
  return getPrismaClient(getActiveDatabaseRole(), domain);
}

/** Technical identity through the owning-domain pool; no App rows or new grants. */
export async function getDataDomainRuntimeIdentity(domain: DataDomain) {
  const routing = getDatabaseRoutingStatus(), role = getActiveDatabaseRole();
  if (routing.maintenance) throw new Error('REALTIME_DATABASE_MAINTENANCE');
  const target = role === 'local' ? 'local' as const : getDatabaseReadOrder()[0];
  const connectionString = getDataDomainConnectionString(domain, target,
    target === 'local' ? localConnectionString() : getDatabaseTargetConnectionString(target));
  const url = new URL(connectionString);
  const endpointSha256 = createHash('sha256').update(JSON.stringify({ host: url.hostname.toLowerCase(),
    port: Number(url.port || 5432), database: decodeURIComponent(url.pathname.slice(1)), role: decodeURIComponent(url.username) })).digest('hex');
  const pool = target === 'local' ? getLocalPrismaClientEntry(domain).pool : mirrorPool(target, domain);
  const row = (await pool.query('SELECT current_database() AS name, oid::text FROM pg_database WHERE datname=current_database()')).rows[0];
  const current = getDatabaseRoutingStatus();
  if (!row || current.maintenance || current.revision !== routing.revision) throw new Error('REALTIME_DATABASE_BINDING_CHANGED');
  return { databaseName: String(row.name), databaseOid: String(row.oid), target, endpointSha256,
    routingRevision: routing.revision, role };
}

export function getServerPrismaClient(domain: DataDomain = "core") {
  return routedServerClient(domain);
}

export function getLocalPrismaClient(domain: DataDomain = "core") {
  return guardEmergencyDatabaseClient(getLocalPrismaClientEntry(domain).client, new Set(modelsFor(domain).keys()));
}

export async function disconnectDatabaseTarget(target: DatabaseTarget) {
  await Promise.allSettled([...mirrorJobs.values()]);
  const prefix = `server:${target}:`;
  const entries = [...clients.entries()].filter(([key]) => key.startsWith(prefix));
  await Promise.all(entries.map(async ([key, entry]) => {
    clients.delete(key);
    await Promise.allSettled([entry.client.$disconnect(), entry.pool.end()]);
  }));
  routedServerClients.clear();
  delegateProxies.clear();
}

export async function disconnectPrismaClients() {
  mirrorStopping = true;
  if (mirrorTimer) clearInterval(mirrorTimer);
  mirrorTimer = null;
  await Promise.allSettled([...mirrorJobs.values()]);
  await Promise.all(
    [...clients.values()].map(async ({ client, pool }) => {
      await client.$disconnect();
      await pool.end();
    }),
  );
  clients.clear();
  routedServerClients.clear();
  delegateProxies.clear();
  mirrorStates.clear();
  mirrorStopping = false;
}

export const prisma = new Proxy({} as PrismaClient, {
  get(_target, property) {
    const client = getPrismaClient(getActiveDatabaseRole(), "core");
    const value = Reflect.get(client, property, client) as unknown;
    return typeof value === "function" ? value.bind(client) : value;
  },
});

export { getDatabaseRoutingStatus };
