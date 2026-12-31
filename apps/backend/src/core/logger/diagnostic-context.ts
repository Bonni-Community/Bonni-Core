import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { privateValue } from "../../../scripts/runtime/log-privacy.mjs";

const sessionId = randomUUID();
const startedAt = new Date().toISOString();
function readVersion(relative: string, field: string) {
  try { const value = JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"))[field]; return typeof value === "string" && /^[A-Za-z0-9.+_-]{1,128}$/.test(value) ? value : null; } catch { return null; }
}
const coreVersion = readVersion("../../../package.json", "version");
const modules = new Map<string, Record<string, unknown>>();
const diagnosticModuleKeys = new Set<string>();
type DiagnosticRequestContext = {
  requestId: string; method: string; path: string; moduleId?: string; operationId?: string;
  originRequestId?: string | null; eventId?: string; attemptId?: string;
};
const requests = new AsyncLocalStorage<DiagnosticRequestContext>();
const diagnosticUuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const technicalId = (value: unknown) => typeof value === 'string' && diagnosticUuid.test(value) ? value : undefined;
const technicalEventId = (value: unknown) => typeof value === 'string'
  && (diagnosticUuid.test(value) || /^c[a-z0-9]{24}$/.test(value)) ? value : undefined;

export function isDiagnosticModuleKey(value: unknown): value is string {
  return typeof value === "string" && /^(?:app|addon|plugin|bridge)\.[a-z0-9][a-z0-9.-]{0,158}[a-z0-9]$/.test(value);
}

// Only local package and runtime metadata can register a new journal identity.
export function rememberDiagnosticModule(moduleId: unknown) {
  if (isDiagnosticModuleKey(moduleId)) diagnosticModuleKeys.add(moduleId);
}

export function isRegisteredDiagnosticModule(moduleId: string) {
  return diagnosticModuleKeys.has(moduleId);
}

export function recordModuleDiagnostic(moduleId: string, context: Record<string, unknown>) {
  if (!isDiagnosticModuleKey(moduleId)) return;
  rememberDiagnosticModule(moduleId);
  const safe = privateValue({ ...modules.get(moduleId), ...context, moduleId });
  if (safe.moduleId) modules.set(moduleId, safe);
}

export function getDiagnosticRuntime() {
  return {
    schema: "bonni.diagnostic-context/v1", sessionId, startedAt, coreVersion,
    publishedFrontendVersion: readVersion("../../../public/system/.bonni-prebuilt-release.json", "coreVersion"),
    node: process.version, platform: process.platform, architecture: process.arch, pid: process.pid,
    slotRole: /^[a-z-]{1,32}$/.test(process.env.SYSTEM_SLOT_ROLE || "") ? process.env.SYSTEM_SLOT_ROLE : null,
    modules: [...modules.values()].map(value => ({ ...value })),
  };
}

export function withDiagnosticRequest<T>(context: DiagnosticRequestContext, work: () => T) {
  return requests.run(context, work);
}
export function getDiagnosticRequest() { return requests.getStore(); }

/** Restore persisted technical references, never the publishing user's grants.
 * Unknown legacy origins remain unknown. Invalid diagnostic values must neither
 * leak into logs nor prevent an otherwise authorized financial delivery. */
export function withDiagnosticOutboxAttempt<T>(context: {
  originRequestId: string | null; eventId: string; attemptId: string; moduleId?: string;
}, work: () => T): T {
  const originRequestId = technicalId(context.originRequestId) ?? null;
  const eventId = technicalEventId(context.eventId), attemptId = technicalId(context.attemptId);
  return requests.run(Object.freeze({
    requestId: originRequestId || technicalId(eventId) || randomUUID(), method: 'OUTBOX', path: '[finance-outbox]',
    originRequestId,
    ...(eventId ? { eventId } : {}), ...(attemptId ? { attemptId, operationId: attemptId } : {}),
    ...(context.moduleId ? { moduleId: context.moduleId } : {}),
  }), work);
}
