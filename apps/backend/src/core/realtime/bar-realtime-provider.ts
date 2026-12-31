import { getDiagnosticRequest } from '../logger/diagnostic-context.js';
import { barGenerationAdmitted } from './generation-admission.js';
import { onBarRealtimeAdmissionRevoked } from './admission-state.js';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { createOutboxDispatcher, outboxError, type OutboxStore } from '@bonni/outbox';
import { WebSocket, WebSocketServer } from 'ws';
import { BAR_OPEN_TABS_SCOPE, barOpenTabsSnapshotSchema, barOpenTabsDeltaSchema, barOpenTabsNoticeSchema, realtimeCursorSchema, type BarOpenTabsDelta, type BarOpenTabsDeltaQuery, type BarOpenTabsSnapshot, type BarRealtimeCursor } from '@bonni/core-contracts';
import type { RequestIdentity, RequestSessionAssurance } from '../../platform/auth/request-identity/request-identity-context.js';

export type BarRealtimeProvider = {
  scope: typeof BAR_OPEN_TABS_SCOPE;
  contractVersion: 'bonni.bar-open-tabs/v2';
  generationReady(): Promise<boolean>;
  cursor(): Promise<BarRealtimeCursor>;
  snapshot(): Promise<BarOpenTabsSnapshot>;
  delta(input: BarOpenTabsDeltaQuery): Promise<BarOpenTabsDelta>;
  outbox: OutboxStore;
  pruneHistory?(): Promise<void>;
};
const PATH = '/api/realtime/stueberl/v2';
const fail = (code: string, statusCode = 503): never => { throw Object.assign(new Error(code), { code, statusCode }); };
/** No database client or foreign credentials enter this broker. Registration is
 * staged by the owning module loader and is revoked before its disposal ends. */
export function createBarRealtimeProviderBroker({ now = Date.now, admitGeneration = barGenerationAdmitted }: {
  now?: () => number; admitGeneration?: (readCursor: () => Promise<BarRealtimeCursor>) => Promise<boolean>;
} = {}) {
  type Entry = { provider: BarRealtimeProvider; active: boolean; disposed: boolean; engine: ReturnType<typeof createOutboxDispatcher>; close(): Promise<void> };
  type Ticket = { origin: string; expires: number; leaseUntil: number; entry: Entry; accountId: string; sessionId: string; credentialRevision: string | number };
  let entry: Entry | undefined;
  const tickets = new Map<string, Ticket>(), clients = new Map<WebSocket, Entry>();
  const attachments = new Set<() => void>();
  const stopRevocation = onBarRealtimeAdmissionRevoked(() => { if (entry) revoke(entry); });
  function authorize(identity: RequestIdentity | null, session: RequestSessionAssurance | null) {
    if (!identity || !session || identity.accountId !== session.accountId || identity.credentialRevision !== session.credentialRevision) fail('REALTIME_UNAUTHORIZED', 401);
    const values = [...identity!.roles, ...identity!.permissions];
    if (!identity!.allowedApps.includes('app.stueberlapp') || !values.some(value => ['module.app-stueberlapp.barkeeper', 'access:app:app-stueberlapp:barkeeper'].includes(value))) fail('REALTIME_FORBIDDEN', 403);
    if (!session!.expiresAt || !Number.isFinite(Date.parse(session!.expiresAt)) || Date.parse(session!.expiresAt) <= now()) fail('REALTIME_UNAUTHORIZED', 401);
  }
  function owner(expected = entry) {
    if (!expected || entry !== expected || !expected.active || expected.disposed) fail('REALTIME_MODULE_INACTIVE');
    return expected!;
  }
  async function generationAvailable(value: Entry) {
    owner(value);
    let available: boolean;
    try { available = await value.provider.generationReady() && await admitGeneration(() => value.provider.cursor()); }
    catch (error) { revoke(value); throw error; }
    owner(value);
    if (!available) revoke(value);
    return available;
  }
  async function ready(expected = entry) {
    const value = owner(expected);
    if (!await generationAvailable(value)) fail('REALTIME_RESTORE_GENERATION_UNCONFIRMED');
    return value;
  }
  function revoke(value: Entry) {
    for (const [key, ticket] of tickets) if (ticket.entry === value) tickets.delete(key);
    for (const [client, owner] of clients) if (owner === value) client.close(1008, 'module inactive');
  }
  return {
    stage(moduleKey: string) {
      if (moduleKey !== 'app.stueberlapp') fail('REALTIME_PROVIDER_OWNER_INVALID', 403);
      let local: Entry | undefined, active = false, disposed = false;
      const runtime = Object.freeze({ contractVersion: 'bonni.realtime-provider/v1' as const,
        async generationReady() {
          if (disposed || !active || !local || local.disposed || entry !== local) return false;
          const value = local;
          const admitted = await admitGeneration(() => value.provider.cursor());
          return admitted && !disposed && active && entry === value && !value.disposed;
        },
        originRequestId(): string | null {
          if (disposed || !active) return null;
          const value = getDiagnosticRequest()?.requestId;
          return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value) ? value : null;
        },
        register(provider: BarRealtimeProvider) {
          if (disposed || local || provider?.scope !== BAR_OPEN_TABS_SCOPE || provider.contractVersion !== 'bonni.bar-open-tabs/v2' || !provider.outbox || ['generationReady', 'cursor', 'snapshot', 'delta'].some(key => typeof (provider as any)[key] !== 'function')) fail('REALTIME_PROVIDER_INVALID');
          const engine = createOutboxDispatcher(provider.outbox, { beforeDrain: async () => { const value = owner(local); await generationAvailable(value); await provider.pruneHistory?.(); owner(value); } });
          const value: Entry = { provider, active, disposed: false, engine, close: async () => {} };
          local = value;
          if (active) { if (entry && entry !== value) fail('REALTIME_PROVIDER_ALREADY_ACTIVE'); entry = value; }
          const unregister = engine.register({ channel: 'REALTIME', target: BAR_OPEN_TABS_SCOPE }, async event => {
            try {
            owner(value);
            if (event.sourceModule !== 'app.stueberlapp' || event.domain !== 'stueberl' || event.contractVersion !== provider.contractVersion || event.revision === null || !event.streamId) throw outboxError('REALTIME_EVENT_INVALID', true);
            const current = realtimeCursorSchema.parse(await provider.cursor());
            // Old-generation transport may survive restore; never rebroadcast it.
            if (event.streamId !== current.streamId) return;
            if (event.revision < 0n || event.revision > BigInt(current.revision)) throw outboxError('REALTIME_EVENT_REVISION_INVALID', true);
            const notice = barOpenTabsNoticeSchema.parse({ type: 'invalidate', scope: BAR_OPEN_TABS_SCOPE, eventId: event.eventId, streamId: event.streamId, revision: String(event.revision) });
            // Invalidations are transient hints. A closed V2 gate suppresses
            // broadcast but must not accumulate an unbounded transport backlog.
            // Durable business data, revision and 24h history remain intact.
            if (!await generationAvailable(value)) return;
            const json = JSON.stringify(notice);
            for (const [client, owner] of clients) if (owner === value) {
              if (client.bufferedAmount > 8192) client.close(1013, 'resnapshot');
              else if (client.readyState === WebSocket.OPEN) client.send(json);
            }
            } catch (error) {
              if (error instanceof Error || error !== null && typeof error === 'object') throw error;
              throw outboxError('REALTIME_DELIVERY_FAILED');
            }
          });
          const stopMonitor = engine.watch(async notice => { const { logger } = await import('../logger/logger.js'); logger[notice.level](notice.code, { domain: 'stueberl', channel: 'REALTIME', scope: BAR_OPEN_TABS_SCOPE, ...('pending' in notice ? { pending: notice.pending, oldestAgeMs: notice.oldestAgeMs } : {}) }); });
          let closing: Promise<void> | undefined;
          value.close = () => {
            if (closing) return closing;
            value.disposed = true; value.active = false; if (entry === value) entry = undefined; revoke(value);
            closing = Promise.all([unregister(), stopMonitor(), engine.stop()]).then(() => undefined);
            return closing;
          };
          return value.close;
        },
      });
      return { runtime,
        activate() { if (disposed) fail('REALTIME_PROVIDER_DISPOSED'); if (local && entry && entry !== local) fail('REALTIME_PROVIDER_ALREADY_ACTIVE'); active = true; if (local) { local.active = true; entry = local; } },
        async dispose() { if (disposed) return local?.close(); disposed = true; active = false; await local?.close(); },
      };
    },
    async snapshot(identity: RequestIdentity | null, session: RequestSessionAssurance | null) {
      authorize(identity, session); const value = await ready();
      const result = barOpenTabsSnapshotSchema.parse(await value.provider.snapshot());
      await ready(value); authorize(identity, session); return result;
    },
    async delta(identity: RequestIdentity | null, session: RequestSessionAssurance | null, query: BarOpenTabsDeltaQuery) {
      authorize(identity, session); const value = await ready();
      const result = barOpenTabsDeltaSchema.parse(await value.provider.delta(query));
      await ready(value); authorize(identity, session); return result;
    },
    async issue(identity: RequestIdentity | null, session: RequestSessionAssurance | null, origin: string | undefined) {
      authorize(identity, session); if (!origin || origin === 'null') fail('REALTIME_ORIGIN_REQUIRED', 403);
      const value = await ready(); authorize(identity, session); const time = now();
      for (const [key, ticket] of tickets) if (ticket.expires <= time) tickets.delete(key);
      if (tickets.size >= 1000) fail('REALTIME_CAPACITY');
      const key = randomBytes(32).toString('base64url'), leaseMs = Math.max(1, Math.min(30000, Date.parse(session!.expiresAt!) - time));
      tickets.set(key, { origin: origin!, expires: Math.min(time + 15000, time + leaseMs), leaseUntil: time + leaseMs, entry: value, accountId: identity!.accountId, sessionId: session!.sessionId, credentialRevision: identity!.credentialRevision });
      return { ticket: key, path: PATH as typeof PATH, protocol: 'bonni.v2' as const, leaseMs };
    },
    attach(server: Server) {
      const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false, handleProtocols: protocols => protocols.has('bonni.v2') ? 'bonni.v2' : false });
      const upgrade = (request: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
        if (request.url?.split('?')[0] !== PATH) return;
        const protocols = String(request.headers['sec-websocket-protocol'] ?? '').split(',').map(value => value.trim());
        const key = protocols.find(value => value.startsWith('ticket.'))?.slice(7) ?? '', ticket = tickets.get(key);
        tickets.delete(key);
        if (!protocols.includes('bonni.v2') || !ticket || (ticket.expires <= now() || ticket.leaseUntil <= now()) || ticket.origin !== request.headers.origin) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
        void ready(ticket.entry).then(() => {
          if (socket.destroyed) return;
          if (ticket.leaseUntil <= now()) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
          wss.handleUpgrade(request, socket, head, client => {
            if (clients.size >= 200) { client.close(1013, 'capacity'); return; }
            clients.set(client, ticket.entry);
            const timer = setTimeout(() => client.close(1000, 'reauthorize'), Math.max(1, ticket.leaseUntil - now())); timer.unref();
            client.on('close', () => { clearTimeout(timer); clients.delete(client); });
            client.on('error', () => client.terminate()); client.on('message', () => client.close(1008, 'read-only'));
            void ticket.entry.provider.cursor().then(cursor => { if (!ticket.entry.active || ticket.entry.disposed) return; client.send(JSON.stringify({ type: 'cursor', ...realtimeCursorSchema.parse(cursor) })); }).catch(() => client.close(1011, 'unavailable'));
          });
        }).catch(() => socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'));
      };
      server.on('upgrade', upgrade);
      const close = () => { attachments.delete(close); server.off('upgrade', upgrade); for (const client of clients.keys()) client.terminate(); clients.clear(); tickets.clear(); wss.close(); };
      attachments.add(close); server.once('close', close); return close;
    },
    async dispose() { stopRevocation(); await entry?.close(); for (const close of [...attachments]) close(); },
  };
}
export const barRealtimeProvider = createBarRealtimeProviderBroker();
export const createStagedBarRealtimeRuntime = (moduleKey: string) => barRealtimeProvider.stage(moduleKey);
