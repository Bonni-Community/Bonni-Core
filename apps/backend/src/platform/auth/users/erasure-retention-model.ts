import { createHash } from "node:crypto";
import type { RetentionCandidate } from './erasure-retention-vault.js';
import type { ErasureSubject } from './erasure-cycle.js';
import type { Actor } from './erasure-workflow.js';

export type RetentionValue = string | number | boolean | null | RetentionValue[] | { [key: string]: RetentionValue };
type Row = Record<string, unknown>;
export type RetentionField = { name: string; type: string; primary?: boolean; list?: boolean; nullable?: boolean; unique?: boolean; relation?: boolean; enum?: boolean };
export type RetentionSelection = { action: 'delete' } | { action: 'retain'; reason: string; until: string };
const object = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Stable representation shared with the owning app participants. */
export function retentionJson(value: unknown): RetentionValue {
  if (value === null || value === undefined) return value ?? null;
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { $bytes: Buffer.from(value).toString("base64") };
  if (Array.isArray(value)) return value.map(retentionJson);
  if (typeof value === "object") {
    const row = value as Row;
    if (typeof row.toJSON === "function" && Object.getPrototypeOf(value) !== Object.prototype) return retentionJson(row.toJSON());
    return Object.fromEntries(Object.keys(row).sort().map(k => [k, retentionJson(row[k])]));
  }
  if ((typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') || (typeof value === "number" && !Number.isFinite(value))) throw Error("ERASURE_RETENTION_DATA_INVALID");
  return value;
}
export const retentionHash = (value: unknown) => createHash("sha256").update(JSON.stringify(retentionJson(value))).digest("hex");
export const retainedSubjectId = (requestId: string) => "retained_" + retentionHash(requestId).slice(0, 40);
export function retentionDescriptor(module: string, model: string, primary: readonly string[], row: Row, category: string, required = false): RetentionCandidate {
  const locator = Object.fromEntries(primary.map(field => [field, retentionJson(row[field])]));
  if (!primary.length || Object.values(locator).some(v => v == null)) throw Error("ERASURE_RETENTION_LOCATOR_INVALID");
  return { key: retentionHash([module, model, locator]), module, model, locator, category, required,
    fingerprint: retentionHash(row), label: String(row.invoiceNumber || row.bookingNumber || row.displayName || model), occurredAt: row.issuedAt || row.createdAt || row.updatedAt || null };
}
const safeFields = new Set(["status", "state", "type", "kind", "currency", "method", "paymentMethod", "settlementOwner", "operation", "operationType",
  "unit", "unitType", "direction", "eventType", "entryType", "source", "sourceType", "protocol", "invoiceNumber", "number", "bookingNumber", "transactionNumber"]);
/** Financial amounts, dates, enum values and row relations stay intact. Free
 * text, document snapshots and personal extensions move to the sealed vault. */
export function anonymizeRetainedRow(row: Row, fields: readonly RetentionField[], subject: ErasureSubject): Row {
  const identifiers = new Set([...subject.accountIds, ...subject.personIds, ...subject.memberIds]);
  const replacement = retainedSubjectId(subject.requestId), data: Row = {};
  for (const field of fields) {
    const name = field.name, value = row[name];
    if (field.primary || value == null) continue;
    if (field.list) {
      if (!Array.isArray(value)) throw Error('ERASURE_RETENTION_DATA_INVALID');
      data[name] = /Ids$|Keys$/i.test(name) ? value.map((v: unknown) => typeof v === 'string' && identifiers.has(v) ? replacement : v) : [];
    } else if (field.type === "Json" || field.type === "Bytes") {
      data[name] = field.nullable ? null : field.type === "Json" ? { archived: true } : Buffer.alloc(0);
    } else if (field.type === "String") {
      if (typeof value === 'string' && identifiers.has(value) && field.relation) continue;
      if (typeof value === 'string' && identifiers.has(value)) data[name] = field.nullable ? null : replacement;
      else if (/Id$|Key$|Hash$|Fingerprint$/i.test(name) || /(?:Status|State|Type|Kind|Method|Currency|Version)$/.test(name) || ["accountCode", "taxCode", "vatCode", "costCenterCode"].includes(name) || safeFields.has(name) || field.enum) continue;
      else data[name] = field.nullable ? null : field.unique ? `archived_${retentionHash([subject.requestId, name, value]).slice(0, 40)}` : "Archiviert";
    } else if (field.type === "DateTime" && /birth|geburt/i.test(name)) data[name] = field.nullable ? null : new Date(0);
  }
  return data;
}
export function validateRetentionDecisions<T extends RetentionCandidate>(candidates: readonly T[], decisions: unknown, now = new Date()): Array<T & RetentionSelection> {
  if (!Array.isArray(decisions) || decisions.length !== candidates.length || decisions.length > 2000) throw Error("ERASURE_RETENTION_PLAN_INCOMPLETE");
  const byKey = new Map<string, Row>();
  for (const decision of decisions) {
    if (!object(decision) || typeof decision.key !== 'string') throw Error('ERASURE_RETENTION_PLAN_INCOMPLETE');
    byKey.set(decision.key, decision);
  }
  if (byKey.size !== decisions.length) throw Error("ERASURE_RETENTION_PLAN_INCOMPLETE");
  return candidates.map(candidate => {
    const d = byKey.get(candidate.key);
    if (!d || (d.action !== 'retain' && d.action !== 'delete') || (candidate.required && d.action !== "retain")) throw Error("ERASURE_RETENTION_PLAN_INCOMPLETE");
    if (d.action === 'delete') return { ...candidate, action: 'delete' };
    if (typeof d.reason !== "string" || d.reason.trim().length < 8 || d.reason.length > 500 ||
      typeof d.until !== "string" || !Number.isFinite(Date.parse(d.until)) || Date.parse(d.until) <= now.getTime() ||
      Date.parse(d.until) > now.getTime() + 30 * 366 * 86_400_000) throw Error("ERASURE_RETENTION_PERIOD_REQUIRED");
    return { ...candidate, action: 'retain', until: new Date(d.until).toISOString(), reason: d.reason.trim() };
  });
}

export function retentionApprovalBinding(requestId: string, revision: number, scopeHash: string, records: readonly (RetentionCandidate & RetentionSelection)[], actor: Actor) {
 return "erasure-retain:" + requestId + ":" + retentionHash([revision, scopeHash, records, actor.id, actor.personId, actor.sessionId, actor.revision]);
}
