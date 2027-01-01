import { barRealtime } from '../realtime/bar-realtime.js';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { outboxError, type OutboxEvent, type OutboxMonitorReporter } from "@bonni/outbox";
import { appendFinanceOutboxEvent, createFinanceOutboxStore, financeTransaction, type FinanceClaim, type FinanceDatabase, type FinanceOutcome } from "./finance-outbox-store.js";
import { backfillFinanceOutbox, createFinanceOutboxCoordinator, type FinanceReconcileReporter } from "./finance-outbox-coordinator.js";
import { getDiagnosticRequest, withDiagnosticOutboxAttempt } from "../logger/diagnostic-context.js";

import { env } from "../config/env.js";
import { dataDomainForModule, type DataDomain } from "../database/data-domains.js";
import { getVerifiedRequestIdentity } from "../../platform/auth/request-identity/request-identity-context.js";

export const DOMAIN_MESSAGE_CONTRACT_VERSION = "bonni.domain-messages/v1" as const;

const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_RETENTION_SECONDS = 30 * 24 * 60 * 60;
const MAX_DELIVERY_ATTEMPTS = 5;
const MAX_DELIVERY_ATTEMPTS_ERROR = "DOMAIN_MESSAGE_MAX_ATTEMPTS_REACHED";
const MIN_RETRY_TIMER_MS = 10;
const MAX_RETRY_TIMER_MS = 60 * 60 * 1000;

const durableSettlementProtocols = new Set<string>([
  "bonni.finance.kontor.account-operation.requested/v1",
  "bonni.finance.stueberl.account-operation.updated/v1",
  "bonni.finance.kontor.purchasing.requested/v1",
  "bonni.finance.stueberl.purchasing.updated/v1",
  "bonni.finance.stueberl.settlement.updated/v2",
  "bonni.finance.kontor.receivable.requested/v2",
  "bonni.finance.kontor.receivable.requested/v1",
  "bonni.finance.kontor.cash-payment.reported/v1",
  "bonni.finance.kontor.card-payment.reported/v1",
  "bonni.finance.stueberl.settlement.updated/v1",
  "bonni.finance.kontor.hocket-settlement.released/v1",
  "bonni.finance.hocket.settlement.updated/v1",
  "bonni.finance.kontor.hocket-hospitality.reported/v1",
  "bonni.finance.hocket.hospitality.received/v1",
  "bonni.finance.pos.cash-transfer.requested/v1",
  "bonni.finance.stueberl.cash-transfer.completed/v1",
  "bonni.finance.stueberl.accounting.completed/v1",
  "bonni.finance.kontor.invoice.requested/v1",
  "bonni.finance.pos.invoice.completed/v1",
  "bonni.finance.kontor.subledger.reported/v1",
]);

type DomainMessageRuntimeOptions = Readonly<{
  retryBackoffMs?: number;
  retrySweepIntervalMs?: number;
  now?: () => Date;
  monitorIntervalMs?: number;
  report?: OutboxMonitorReporter;
  reportReconcile?: FinanceReconcileReporter;
}>;

type ProtocolPolicy = Readonly<{
  protocol: string;
  sourceModule: string;
  sourceDomain: DataDomain;
  targetModule: string;
  targetDomain: DataDomain;
}>;

const protocolPolicies: readonly ProtocolPolicy[] = Object.freeze([
  Object.freeze({ protocol: "bonni.finance.kontor.purchasing.requested/v1", sourceModule: "app.stueberlapp", sourceDomain: "stueberl", targetModule: "app.kontorapp", targetDomain: "kontor" }),
  Object.freeze({ protocol: "bonni.finance.stueberl.purchasing.updated/v1", sourceModule: "app.kontorapp", sourceDomain: "kontor", targetModule: "app.stueberlapp", targetDomain: "stueberl" }),
  Object.freeze({ protocol: "bonni.finance.kontor.hocket-hospitality.reported/v1", sourceModule: "app.hocketapp", sourceDomain: "hocket", targetModule: "app.kontorapp", targetDomain: "kontor" }),
  Object.freeze({ protocol: "bonni.finance.hocket.hospitality.received/v1", sourceModule: "app.kontorapp", sourceDomain: "kontor", targetModule: "app.hocketapp", targetDomain: "hocket" }),
  Object.freeze({
    protocol: "bonni.finance.kontor.account-operation.requested/v1",
    sourceModule: "app.stueberlapp",
    sourceDomain: "stueberl",
    targetModule: "app.kontorapp",
    targetDomain: "kontor",
  }),
  Object.freeze({
    protocol: "bonni.finance.stueberl.account-operation.updated/v1",
    sourceModule: "app.kontorapp",
    sourceDomain: "kontor",
    targetModule: "app.stueberlapp",
    targetDomain: "stueberl",
  }),
  Object.freeze({
    protocol: "bonni.finance.stueberl.settlement.updated/v2",
    sourceModule: "app.kontorapp",
    sourceDomain: "kontor",
    targetModule: "app.stueberlapp",
    targetDomain: "stueberl",
  }),
  Object.freeze({
    protocol: "bonni.finance.stueberl.history.requested/v1",
    sourceModule: "app.kontorapp", sourceDomain: "kontor",
    targetModule: "app.stueberlapp", targetDomain: "stueberl",
  }),
  Object.freeze({
    protocol: "bonni.finance.kontor.history.page/v1",
    sourceModule: "app.stueberlapp", sourceDomain: "stueberl",
    targetModule: "app.kontorapp", targetDomain: "kontor",
  }),
  Object.freeze({
    protocol: "bonni.finance.kontor.receivable.requested/v2",
    sourceModule: "app.stueberlapp", sourceDomain: "stueberl",
    targetModule: "app.kontorapp", targetDomain: "kontor",
  }),
  Object.freeze({
    protocol: "bonni.finance.pos.cash-transfer.requested/v1",
    sourceModule: "app.stueberlapp",
    sourceDomain: "stueberl",
    targetModule: "app.posapp",
    targetDomain: "pos",
  }),
  Object.freeze({
    protocol: "bonni.finance.stueberl.cash-transfer.completed/v1",
    sourceModule: "app.posapp",
    sourceDomain: "pos",
    targetModule: "app.stueberlapp",
    targetDomain: "stueberl",
  }),
  Object.freeze({
    protocol: "bonni.finance.stueberl.accounting.completed/v1",
    sourceModule: "app.posapp",
    sourceDomain: "pos",
    targetModule: "app.stueberlapp",
    targetDomain: "stueberl",
  }),
  Object.freeze({
    protocol: "bonni.finance.kontor.invoice.requested/v1",
    sourceModule: "app.posapp",
    sourceDomain: "pos",
    targetModule: "app.kontorapp",
    targetDomain: "kontor",
  }),
  Object.freeze({
    protocol: "bonni.finance.pos.invoice.completed/v1",
    sourceModule: "app.kontorapp",
    sourceDomain: "kontor",
    targetModule: "app.posapp",
    targetDomain: "pos",
  }),
  Object.freeze({
    protocol: "bonni.finance.kontor.subledger.reported/v1",
    sourceModule: "app.posapp",
    sourceDomain: "pos",
    targetModule: "app.kontorapp",
    targetDomain: "kontor",
  }),
  Object.freeze({
    protocol: "bonni.finance.kontor.receivable.requested/v1",
    sourceModule: "app.stueberlapp",
    sourceDomain: "stueberl",
    targetModule: "app.kontorapp",
    targetDomain: "kontor",
  }),
  Object.freeze({
    protocol: "bonni.finance.kontor.cash-payment.reported/v1",
    sourceModule: "app.stueberlapp",
    sourceDomain: "stueberl",
    targetModule: "app.kontorapp",
    targetDomain: "kontor",
  }),
  Object.freeze({
    protocol: "bonni.finance.kontor.card-payment.reported/v1",
    sourceModule: "app.jeldapp",
    sourceDomain: "pos",
    targetModule: "app.kontorapp",
    targetDomain: "kontor",
  }),
  Object.freeze({
    protocol: "bonni.finance.stueberl.settlement.updated/v1",
    sourceModule: "app.kontorapp",
    sourceDomain: "kontor",
    targetModule: "app.stueberlapp",
    targetDomain: "stueberl",
  }),
  Object.freeze({
    protocol: "bonni.finance.kontor.hocket-settlement.released/v1",
    sourceModule: "app.hocketapp",
    sourceDomain: "hocket",
    targetModule: "app.kontorapp",
    targetDomain: "kontor",
  }),
  Object.freeze({
    protocol: "bonni.finance.hocket.settlement.updated/v1",
    sourceModule: "app.kontorapp",
    sourceDomain: "kontor",
    targetModule: "app.hocketapp",
    targetDomain: "hocket",
  }),
]);

type DomainMessageHandlerInput = Readonly<{
  messageId: string;
  correlationId: string;
  protocol: string;
  sourceDomain: DataDomain;
  sourceRecordId: string | null;
  initiatedByAccountId: string | null;
  payloadHash: string;
  payload: Readonly<Record<string, unknown>>;
}>;

type DomainMessageHandlerResult = Readonly<{
  targetRecordId?: string | null;
  result?: unknown;
}> | void;

type DomainMessageHandler = (
  input: DomainMessageHandlerInput,
) => Promise<DomainMessageHandlerResult>;

type RegisteredHandler = {
  moduleKey: string;
  handler: DomainMessageHandler;
  inFlight: Set<Promise<unknown>>;
};

const handlers = new Map<string, RegisteredHandler>();

function trackWork<T>(inFlight: Set<Promise<unknown>>, work: Promise<T>): Promise<T> {
  inFlight.add(work);
  void work.then(() => inFlight.delete(work), () => inFlight.delete(work));
  return work;
}

function isDurableSettlementProtocol(protocol: string) {
  return durableSettlementProtocols.has(protocol);
}

function policyForPublishing(moduleKey: string, protocol: string) {
  const policy = protocolPolicies.find((entry) => (
    entry.sourceModule === moduleKey && entry.protocol === protocol
  ));
  if (!policy) throw new Error(`DOMAIN_MESSAGE_PROTOCOL_PUBLISH_DENIED:${moduleKey}:${protocol}`);
  return policy;
}

function policyForReceiving(moduleKey: string, protocol: string) {
  const policy = protocolPolicies.find((entry) => (
    entry.targetModule === moduleKey && entry.protocol === protocol
  ));
  if (!policy) throw new Error(`DOMAIN_MESSAGE_PROTOCOL_RECEIVE_DENIED:${moduleKey}:${protocol}`);
  return policy;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, canonicalize(entry)]),
  );
}

function canonicalPayload(payload: unknown, protocol?: string) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("DOMAIN_MESSAGE_PAYLOAD_OBJECT_REQUIRED");
  }
  const serialized = JSON.stringify(canonicalize(payload));
  const limit = ["bonni.finance.kontor.receivable.requested/v2", "bonni.finance.kontor.history.page/v1", "bonni.finance.kontor.purchasing.requested/v1"].includes(protocol || "") ? 512 * 1024 : MAX_PAYLOAD_BYTES;
  if (Buffer.byteLength(serialized, "utf8") > limit) {
    throw new Error("DOMAIN_MESSAGE_PAYLOAD_TOO_LARGE");
  }
  return serialized;
}

function payloadHash(serialized: string) {
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}

function encryptionKey(targetDomain: DataDomain, protocol: string) {
  return createHash("sha256")
    .update(env.MASTER_KEY, "utf8")
    .update("bonni:domain-message:v1", "utf8")
    .update(targetDomain, "utf8")
    .update(protocol, "utf8")
    .digest();
}

function payloadAad(input: {
  correlationId: string;
  protocol: string;
  sourceDomain: string;
  targetDomain: string;
}) {
  return Buffer.from([
    "bonni:domain-message:v1",
    input.correlationId,
    input.protocol,
    input.sourceDomain,
    input.targetDomain,
  ].join("\u0000"), "utf8");
}

function encryptPayload(serialized: string, metadata: Parameters<typeof payloadAad>[0]) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(metadata.targetDomain as DataDomain, metadata.protocol), iv);
  cipher.setAAD(payloadAad(metadata));
  const encrypted = Buffer.concat([cipher.update(serialized, "utf8"), cipher.final()]);
  return ["bdm1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

function decryptPayload(ciphertext: string, metadata: Parameters<typeof payloadAad>[0]) {
  const [version, iv, tag, encrypted] = ciphertext.split(".");
  if (version !== "bdm1" || !iv || !tag || !encrypted) {
    throw new Error("DOMAIN_MESSAGE_CIPHERTEXT_INVALID");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(metadata.targetDomain as DataDomain, metadata.protocol),
    Buffer.from(iv, "base64url"),
  );
  decipher.setAAD(payloadAad(metadata));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(encrypted, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

function cleanKey(value: unknown, label: string, maxLength = 200) {
  const result = String(value || "").trim();
  if (!result || result.length > maxLength || !/^[A-Za-z0-9._:/-]+$/.test(result)) {
    throw new Error(`DOMAIN_MESSAGE_${label}_INVALID`);
  }
  return result;
}

function publicMessage(message: Record<string, any>) {
  return Object.freeze({
    id: message.id,
    correlationId: message.correlationId,
    protocol: message.protocol,
    sourceDomain: message.sourceDomain,
    targetDomain: message.targetDomain,
    sourceRecordId: message.sourceRecordId,
    targetRecordId: message.targetRecordId,
    payloadHash: message.payloadHash,
    status: message.status,
    initiatedByAccountId: message.initiatedByAccountId,
    expiresAt: message.expiresAt,
    deliveredAt: message.deliveredAt,
    rejectedAt: message.rejectedAt,
    failedAt: message.failedAt,
    lastErrorCode: message.lastErrorCode,
    createdAt: message.createdAt,
    updatedAt: message.updatedAt,
  });
}

type FinanceHandlerRegistration={moduleKey:string;handler:DomainMessageHandler;inFlight?:Set<Promise<unknown>>};
/** Private transport port. Public module publications and receiver inputs retain v1. */
/** Private transport port. Public module publications and receiver inputs retain v1. */
export function createDomainMessageFinanceAdapter(prisma: PrismaClient, options: {
    handlerFor(protocol: string): FinanceHandlerRegistration | undefined;
    now?: () => Date;
}) {
    const database: FinanceDatabase = prisma, outcomes = new Map<string, FinanceOutcome>(), now = options.now ?? (() => new Date());
    const store = createFinanceOutboxStore(database, outcomes, { now, durable: isDurableSettlementProtocol,
        afterDelivered(message) { if (message.targetDomain === 'stueberl')
            barRealtime.invalidate(); } });
    async function deliver(event: OutboxEvent) {
        const token = event.leaseToken;
        if (!token)
            throw outboxError('DOMAIN_MESSAGE_DELIVERY_LEASE_REQUIRED');
        const message = await database.domainMessage.findUnique({ where: { id: event.recordId } });
        if (!message || message.protocol !== event.target || message.payloadHash !== event.contentHash || message.idempotencyKey !== event.idempotencyKey)
            throw outboxError('DOMAIN_MESSAGE_OUTBOX_REFERENCE_INVALID');
        if (message.status === 'DELIVERED' || message.status === 'REJECTED' || message.status === 'EXPIRED') {
            outcomes.set(token, { kind: 'settled', status: message.status });
            if (message.status !== 'DELIVERED')
                throw outboxError(message.status === 'EXPIRED' ? 'DOMAIN_MESSAGE_EXPIRED' : 'DOMAIN_MESSAGE_REJECTED', true);
            return;
        }
        if (!isDurableSettlementProtocol(message.protocol) && message.expiresAt <= now()) {
            outcomes.set(token, { kind: 'expired', code: 'DOMAIN_MESSAGE_EXPIRED' });
            throw outboxError('DOMAIN_MESSAGE_EXPIRED', true);
        }
        if (!isDurableSettlementProtocol(message.protocol) && await database.domainMessageAttempt.count({ where: { messageId: message.id } }) >= MAX_DELIVERY_ATTEMPTS) {
            outcomes.set(token, { kind: 'exhausted', code: MAX_DELIVERY_ATTEMPTS_ERROR });
            throw outboxError(MAX_DELIVERY_ATTEMPTS_ERROR, true);
        }
        const registration = options.handlerFor(message.protocol);
        if (!registration) {
            outcomes.set(token, { kind: 'inactive', code: 'DOMAIN_MESSAGE_HANDLER_REVOKED' });
            throw outboxError('DOMAIN_MESSAGE_HANDLER_REVOKED');
        }
        policyForReceiving(registration.moduleKey, message.protocol);
        const attemptId = (event as FinanceClaim).attemptId;
        if (!attemptId)
            throw outboxError('DOMAIN_MESSAGE_DELIVERY_ATTEMPT_REQUIRED');
        try {
            await withDiagnosticOutboxAttempt({ originRequestId: event.originRequestId, eventId: event.eventId, attemptId, moduleId: registration.moduleKey }, async () => {
                if (!message.payloadCiphertext)
                    throw new Error('DOMAIN_MESSAGE_PAYLOAD_MISSING');
                const serialized = decryptPayload(message.payloadCiphertext, message);
                if (payloadHash(serialized) !== message.payloadHash)
                    throw new Error('DOMAIN_MESSAGE_PAYLOAD_HASH_MISMATCH');
                const parsed = JSON.parse(serialized) as Record<string, unknown>;
                const result = await registration.handler(Object.freeze({ messageId: message.id, correlationId: message.correlationId, protocol: message.protocol,
                    sourceDomain: message.sourceDomain as DataDomain, sourceRecordId: message.sourceRecordId, initiatedByAccountId: message.initiatedByAccountId,
                    payloadHash: message.payloadHash, payload: Object.freeze(parsed) }));
                const resultSerialized = JSON.stringify(canonicalize(result?.result ?? null));
                outcomes.set(token, { kind: 'delivered', targetRecordId: result?.targetRecordId || null, resultHash: payloadHash(resultSerialized), remoteIdentity: registration.moduleKey });
            });
        }
        catch (error) {
            const code = String((error as {
                code?: unknown;
            })?.code || (error as Error)?.message || 'DOMAIN_MESSAGE_HANDLER_FAILED').slice(0, 180);
            const status = Number((error as {
                statusCode?: unknown;
            })?.statusCode || 0), rejected = status >= 400 && status < 500;
            outcomes.set(token, { kind: 'failed', code, rejected, remoteIdentity: registration.moduleKey });
            throw outboxError(/^[A-Z][A-Z0-9_]{0,99}$/.test(code) ? code : 'DOMAIN_MESSAGE_HANDLER_FAILED', rejected);
        }
    }
    return { store, deliver, backfill: () => backfillFinanceOutbox(database), close() { outcomes.clear(); } };
}
const financeCoordinators=new WeakMap<PrismaClient,ReturnType<typeof createFinanceOutboxCoordinator>>();
function financeCoordinator(prisma: PrismaClient, options: DomainMessageRuntimeOptions) {
    let coordinator = financeCoordinators.get(prisma);
    if (!coordinator || coordinator.closed) {
        coordinator = createFinanceOutboxCoordinator(prisma, createDomainMessageFinanceAdapter(prisma, { handlerFor: protocol => handlers.get(protocol), now: options.now }), {
            now: options.now, intervalMs: retryTimerMs(options.retrySweepIntervalMs, 1000), monitorIntervalMs: options.monitorIntervalMs, report: options.report, reportReconcile: options.reportReconcile
        });
        financeCoordinators.set(prisma, coordinator);
    }
    return coordinator;
}

function retryTimerMs(value: unknown, fallback: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), MIN_RETRY_TIMER_MS), MAX_RETRY_TIMER_MS);
}

type DomainMessagePublishInput = Readonly<{
  protocol: string;
  correlationId?: string;
  idempotencyKey: string;
  sourceRecordId?: string | null;
  payload: Record<string, unknown>;
  retentionSeconds?: number;
}>;

type PendingDomainMessageSubscription = {
  protocol: string;
  registration: RegisteredHandler;
  stopDelivery?: () => Promise<void>;
  released: boolean;
};

function runtimeStateError(code: string) {
  return Object.assign(new Error(code), { code, statusCode: 503 });
}

function idempotencyConflict(): never {
  throw Object.assign(new Error("DOMAIN_MESSAGE_IDEMPOTENCY_CONFLICT"), {
    code: "DOMAIN_MESSAGE_IDEMPOTENCY_CONFLICT",
    statusCode: 409,
  });
}

async function publishDomainMessage(moduleKey: string, prisma: PrismaClient, sourceDomain: DataDomain, input: DomainMessagePublishInput, inFlight: Set<Promise<unknown>>, kick: () => Promise<void>) {
    const protocol = cleanKey(input.protocol, "PROTOCOL", 180), policy = policyForPublishing(moduleKey, protocol);
    if (policy.sourceDomain !== sourceDomain)
        throw new Error("DOMAIN_MESSAGE_SOURCE_DOMAIN_MISMATCH");
    const requestedCorrelationId = input.correlationId ? cleanKey(input.correlationId, "CORRELATION_ID") : null;
    const sourceRecordId = input.sourceRecordId ? cleanKey(input.sourceRecordId, "SOURCE_RECORD_ID") : null;
    const rawIdempotencyKey = cleanKey(input.idempotencyKey, "IDEMPOTENCY_KEY");
    const idempotencyKey = createHash("sha256").update(moduleKey).update("\u0000").update(rawIdempotencyKey).digest("hex");
    const serialized = canonicalPayload(input.payload, input.protocol), hash = payloadHash(serialized), durable = isDurableSettlementProtocol(protocol);
    const identity = getVerifiedRequestIdentity(), originRequestId = getDiagnosticRequest()?.requestId || null;
    const correlationId = requestedCorrelationId || randomUUID();
    const retentionSeconds = durable ? MAX_RETENTION_SECONDS : Math.min(Math.max(Number(input.retentionSeconds || 7 * 24 * 60 * 60), 60), MAX_RETENTION_SECONDS);
    const message = await financeTransaction(prisma, async (transaction) => {
        const existing = await transaction.domainMessage.findUnique({ where: { idempotencyKey } });
        let current = existing, rearm = false;
        if (existing) {
            if (existing.payloadHash !== hash || existing.protocol !== protocol || existing.sourceDomain !== sourceDomain || existing.targetDomain !== policy.targetDomain
                || (existing.sourceRecordId ?? null) !== sourceRecordId || (requestedCorrelationId !== null && existing.correlationId !== requestedCorrelationId))
                idempotencyConflict();
            const metadata = { correlationId: existing.correlationId, protocol: existing.protocol, sourceDomain: existing.sourceDomain, targetDomain: existing.targetDomain };
            if (durable && ['EXPIRED', 'FAILED'].includes(existing.status)) {
                await transaction.domainMessage.updateMany({ where: { id: existing.id, status: existing.status }, data: { status: 'PENDING', failedAt: null, lastErrorCode: null,
                        ...(!existing.payloadCiphertext ? { payloadCiphertext: encryptPayload(serialized, metadata) } : {}),
                        ...(existing.expiresAt.getTime() <= Date.now() ? { expiresAt: new Date(Date.now() + MAX_RETENTION_SECONDS * 1000) } : {}) } });
                rearm = true;
            }
            else if (durable && existing.status === 'DELIVERING' && !existing.payloadCiphertext) {
                // A legacy missing-payload row can have been claimed just before its
                // owning replay. Repair bytes after the same exact checks, preserving
                // the current transport lease and its public DELIVERING state.
                await transaction.domainMessage.updateMany({ where: { id: existing.id, status: 'DELIVERING', payloadCiphertext: null }, data: {
                        payloadCiphertext: encryptPayload(serialized, metadata),
                        ...(existing.expiresAt.getTime() <= Date.now() ? { expiresAt: new Date(Date.now() + MAX_RETENTION_SECONDS * 1000) } : {})
                    } });
            }
            else if (!durable && ['PENDING', 'FAILED'].includes(existing.status) && existing.expiresAt.getTime() <= Date.now()) {
                await transaction.domainMessage.updateMany({ where: { id: existing.id, status: existing.status }, data: { status: 'EXPIRED', payloadCiphertext: null, failedAt: new Date(), lastErrorCode: 'DOMAIN_MESSAGE_EXPIRED' } });
            }
            else if (existing.status === 'FAILED') {
                const attemptCount = await transaction.domainMessageAttempt.count({ where: { messageId: existing.id } });
                if (attemptCount < MAX_DELIVERY_ATTEMPTS && existing.payloadCiphertext) {
                    await transaction.domainMessage.updateMany({ where: { id: existing.id, status: 'FAILED' }, data: { status: 'PENDING', failedAt: null, lastErrorCode: null } });
                    rearm = true;
                }
                else
                    await transaction.domainMessage.updateMany({ where: { id: existing.id, status: 'FAILED' }, data: { payloadCiphertext: null, lastErrorCode: MAX_DELIVERY_ATTEMPTS_ERROR } });
            }
            current = await transaction.domainMessage.findUnique({ where: { id: existing.id } }) || existing;
        }
        else {
            const metadata = { correlationId, protocol, sourceDomain, targetDomain: policy.targetDomain };
            current = await transaction.domainMessage.create({ data: { correlationId, idempotencyKey, protocol, sourceDomain, targetDomain: policy.targetDomain, sourceRecordId,
                    payloadCiphertext: encryptPayload(serialized, metadata), payloadHash: hash, initiatedByAccountId: identity?.accountId || null, originRequestId,
                    expiresAt: new Date(Date.now() + retentionSeconds * 1000) } });
        }
        await appendFinanceOutboxEvent(transaction, current, moduleKey, rearm);
        return current;
    });
    void trackWork(inFlight, kick()).catch(() => undefined);
    return publicMessage(message);
}

function createDomainMessageRuntimeController(
  moduleKey: string,
  prisma: PrismaClient,
  options: DomainMessageRuntimeOptions,
  initiallyActive: boolean,
) {
  const sourceDomain = dataDomainForModule(moduleKey);
  const subscriptions = new Map<string, PendingDomainMessageSubscription>();
  let active = initiallyActive;
  let disposed = false;
  let closing: Promise<void> | undefined;
  const inFlight = new Set<Promise<unknown>>();
  let transport:ReturnType<typeof financeCoordinator>|undefined,releaseOwner:(()=>Promise<void>)|undefined;
  const startTransport=()=>{
    if(!transport||transport.closed){transport=financeCoordinator(prisma,options);releaseOwner=transport.retain();}
    return transport;
  };

  const ensureUsable = () => {
    if (disposed) throw runtimeStateError("DOMAIN_MESSAGE_RUNTIME_DISPOSED");
  };
  const ensureActive = () => {
    ensureUsable();
    if (!active) throw runtimeStateError("DOMAIN_MESSAGE_RUNTIME_NOT_ACTIVE");
  };

  const releaseSubscription = (entry: PendingDomainMessageSubscription) => {
    if (entry.released) return;
    entry.released = true;
    if (subscriptions.get(entry.protocol) === entry) subscriptions.delete(entry.protocol);
    if(entry.stopDelivery)void trackWork(inFlight,entry.stopDelivery()).catch(()=>undefined);
    entry.stopDelivery = undefined;
    if (handlers.get(entry.protocol) === entry.registration) handlers.delete(entry.protocol);
  };

  const registerSubscription = (entry: PendingDomainMessageSubscription) => {
    if (handlers.has(entry.protocol)) {
      throw new Error(`DOMAIN_MESSAGE_HANDLER_ALREADY_REGISTERED:${entry.protocol}`);
    }
    handlers.set(entry.protocol, entry.registration);
  };

  const startSubscription = (entry: PendingDomainMessageSubscription) => {
    const coordinator=startTransport();
    entry.stopDelivery=coordinator.register(entry.protocol);
    void trackWork(inFlight,coordinator.kick()).catch(()=>undefined);
  };

  const activate = () => {
    ensureUsable();
    if (active) return;
    const entries = [...subscriptions.values()].filter((entry) => !entry.released);
    for (const entry of entries) {
      if (handlers.has(entry.protocol)) {
        throw new Error(`DOMAIN_MESSAGE_HANDLER_ALREADY_REGISTERED:${entry.protocol}`);
      }
    }
    const registered: PendingDomainMessageSubscription[] = [];
    try {
      for (const entry of entries) {
        registerSubscription(entry);
        registered.push(entry);
      }
      active = true;
      const coordinator=startTransport();
      for (const entry of entries) startSubscription(entry);
      void trackWork(inFlight,coordinator.kick()).catch(()=>undefined);
    } catch (error) {
      active = false;
      for (const entry of registered.reverse()) {
        if(entry.stopDelivery)void trackWork(inFlight,entry.stopDelivery()).catch(()=>undefined);
        entry.stopDelivery = undefined;
        if (handlers.get(entry.protocol) === entry.registration) handlers.delete(entry.protocol);
      }
      if(releaseOwner){void trackWork(inFlight,releaseOwner()).catch(()=>undefined);releaseOwner=undefined;}
      throw error;
    }
  };

  const dispose = () => {
    if (closing) return closing;
    disposed = true;
    active = false;
    for (const entry of [...subscriptions.values()].reverse()) releaseSubscription(entry);
    subscriptions.clear();
    if(releaseOwner){void trackWork(inFlight,releaseOwner()).catch(()=>undefined);releaseOwner=undefined;}
    closing = (async () => {
      let failed = false;
      // Admitted publications can enqueue delivery while shutdown awaits their write.
      while (inFlight.size) {
        const results = await Promise.allSettled([...inFlight]);
        failed ||= results.some((result) => result.status === 'rejected');
      }
      if (failed) {
        throw runtimeStateError('DOMAIN_MESSAGE_SHUTDOWN_FAILED');
      }
    })();
    return closing;
  };

  const runtime = Object.freeze({
    contractVersion: DOMAIN_MESSAGE_CONTRACT_VERSION,
    async publish(input: DomainMessagePublishInput) {
      ensureActive();
      const coordinator=startTransport();
      return trackWork(inFlight,publishDomainMessage(moduleKey,prisma,sourceDomain,input,inFlight,()=>coordinator.kick()));
    },
    subscribe(protocolValue: string, handler: DomainMessageHandler) {
      ensureUsable();
      const protocol = cleanKey(protocolValue, "PROTOCOL", 180);
      policyForReceiving(moduleKey, protocol);
      if (typeof handler !== "function") throw new Error("DOMAIN_MESSAGE_HANDLER_REQUIRED");
      if (subscriptions.has(protocol)) {
        throw new Error(`DOMAIN_MESSAGE_HANDLER_ALREADY_REGISTERED:${protocol}`);
      }
      let entry: PendingDomainMessageSubscription;
      const registration: RegisteredHandler = {
        moduleKey,
        inFlight,
        handler: async (input) => {
          if (
            !active
            || disposed
            || subscriptions.get(protocol) !== entry
            || handlers.get(protocol) !== registration
          ) {
            throw runtimeStateError("DOMAIN_MESSAGE_RUNTIME_NOT_ACTIVE");
          }
          return handler(input);
        },
      };
      entry = { protocol, registration, released: false };
      subscriptions.set(protocol, entry);
      try {
        if (active) {
          registerSubscription(entry);
          startSubscription(entry);
        }
      } catch (error) {
        releaseSubscription(entry);
        throw error;
      }
      return () => releaseSubscription(entry);
    },
    async get(messageId: string) {
      ensureActive();
      const id = cleanKey(messageId, "MESSAGE_ID");
      const message = await prisma.domainMessage.findUnique({ where: { id } });
      if (!message || (message.sourceDomain !== sourceDomain && message.targetDomain !== sourceDomain)) {
        return null;
      }
      return publicMessage(message as unknown as Record<string, any>);
    },
    async listByCorrelation(correlationIdValue: string) {
      ensureActive();
      const correlationId = cleanKey(correlationIdValue, "CORRELATION_ID");
      const messages = await prisma.domainMessage.findMany({
        where: {
          correlationId,
          OR: [{ sourceDomain }, { targetDomain: sourceDomain }],
        },
        orderBy: { createdAt: "asc" },
      });
      return messages.map((message) => publicMessage(message as unknown as Record<string, any>));
    },
    dispose,
  });

  if(initiallyActive){const coordinator=startTransport();void trackWork(inFlight,coordinator.kick()).catch(()=>undefined);}
  return Object.freeze({ runtime, activate, dispose });
}

export function createStagedModuleDomainMessageRuntime(
  moduleKey: string,
  prisma: PrismaClient,
  options: DomainMessageRuntimeOptions = {},
) {
  return createDomainMessageRuntimeController(moduleKey, prisma, options, false);
}

export function createModuleDomainMessageRuntime(
  moduleKey: string,
  prisma: PrismaClient,
  options: DomainMessageRuntimeOptions = {},
) {
  return createDomainMessageRuntimeController(moduleKey, prisma, options, true).runtime;
}
