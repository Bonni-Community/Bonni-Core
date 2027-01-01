import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { RequestIdentity } from '../../platform/auth/request-identity/request-identity-context.js';
import { realtimeTicketSchema } from '@bonni/core-contracts';
import { WebSocket, WebSocketServer } from 'ws';

const PATH = '/api/realtime/stueberl';
const LEASE_MS = 30_000;
type Ticket = { origin: string; expires: number; leaseUntil: number };
export function createBarRealtime() {
  const tickets = new Map<string, Ticket>();
  const clients = new Set<WebSocket>();
  let revision = 0;
  let enabled = false;
  const disposers = new Set<() => void>();
  function invalidate() {
    const notice = JSON.stringify({ type: 'invalidate', topic: 'stueberl.bar', revision: ++revision });
    for (const client of clients) {
      if (client.bufferedAmount > 8192) { client.terminate(); continue; }
      if (client.readyState === WebSocket.OPEN) client.send(notice);
    }
  }
  function issue(origin: string) {
    const now = Date.now();
    for (const [key, value] of tickets) if (value.expires <= now) tickets.delete(key);
    if (tickets.size >= 1000) throw new Error('REALTIME_CAPACITY');
    const ticket = randomBytes(32).toString('base64url');
    tickets.set(ticket, { origin, expires: now + 15_000, leaseUntil: now + LEASE_MS });
    return realtimeTicketSchema.parse({ ticket, path: PATH, leaseMs: LEASE_MS });
  }
  function issueAuthorized(identity: RequestIdentity | null, origin: string | undefined) {
    const fail = (message: string, statusCode: number): never => { throw Object.assign(new Error(message), { statusCode }); };
    if (!enabled) fail('REALTIME_MODULE_INACTIVE', 503);
    const values = [...(identity?.roles ?? []), ...(identity?.permissions ?? [])];
    if (!identity?.allowedApps.includes('app.stueberlapp') || !values.some(value =>
      ['module.app-stueberlapp.barkeeper', 'access:app:app-stueberlapp:barkeeper'].includes(value))) fail('REALTIME_FORBIDDEN', 403);
    if (!origin || origin === 'null') fail('REALTIME_ORIGIN_REQUIRED', 403);
    return issue(origin!);
  }
  function attach(server: Server) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false,
      handleProtocols: protocols => protocols.has('bonni.v1') ? 'bonni.v1' : false });
    const onUpgrade = (req: import('node:http').IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
      if (req.url?.split('?')[0] !== PATH) return;
      const protocols = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map(p => p.trim());
      const key = protocols.find(p => p.startsWith('ticket.'))?.slice(7) ?? '';
      const ticket = tickets.get(key);
      if (!protocols.includes('bonni.v1') || !ticket || (ticket.expires <= Date.now() || ticket.leaseUntil <= Date.now()) || ticket.origin !== req.headers.origin) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return;
      }
      tickets.delete(key);
      wss.handleUpgrade(req, socket, head, client => {
        if (clients.size >= 200) { client.close(1013, 'capacity'); return; }
        clients.add(client);
        // Short leases force fresh HTTP authorization after role/session changes.
        const timer = setTimeout(() => client.close(1000, 'reauthorize'), Math.max(1, ticket.leaseUntil - Date.now()));
        timer.unref();
        client.on('close', () => { clearTimeout(timer); clients.delete(client); });
        client.on('error', () => client.terminate());
        client.on('message', () => client.close(1008, 'read-only'));
        client.send(JSON.stringify({ type: 'invalidate', topic: 'stueberl.bar', revision }));
      });
    };
    server.on('upgrade', onUpgrade);
    const close = () => { disposers.delete(close); server.off('upgrade', onUpgrade); for (const client of clients) client.terminate(); clients.clear(); tickets.clear(); wss.close(); };
    disposers.add(close);
    server.once('close', close);
    return close;
  }
  return { issueAuthorized, attach, invalidate, issue, setEnabled(value: boolean) { enabled = value; if (!value) { tickets.clear(); for (const client of clients) client.close(1008, 'module inactive'); } }, dispose: () => { for (const close of [...disposers]) close(); } };
}
export const barRealtime = createBarRealtime();
