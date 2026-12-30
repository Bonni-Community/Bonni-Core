import { barOpenTabsSnapshotSchema, barOpenTabsDeltaSchema, barOpenTabsNoticeSchema, realtimeCursorSchema, barRealtimeV2TicketSchema } from '@bonni/core-contracts';
import { createBarOpenTabsState } from './barOpenTabsState.js';
/** Only the trusted Core host authenticates the socket and HTTP reads. */
export function connectBarOpenTabsRealtime({ token, onSnapshot, fetcher = fetch, Socket = WebSocket, target = window }) {
  let stopped = false, socket, reconnect, failures = 0, connected = false, attempt = 0;
  const controller = new AbortController();
  async function get(path, schema, method = 'GET') {
    const response = await fetcher(path, { method, headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw Error('REALTIME_UNAVAILABLE');
    return schema.parse(await response.json());
  }
  const state = createBarOpenTabsState({ onSnapshot,
    fetchSnapshot: () => get('/api/realtime/stueberl/v2/snapshot', barOpenTabsSnapshotSchema),
    fetchDelta: input => get('/api/realtime/stueberl/v2/delta?' + new URLSearchParams(input), barOpenTabsDeltaSchema),
  });
  const retry = () => { connected = false; state.offline(); clearTimeout(reconnect); if (!stopped && target.navigator?.onLine !== false) reconnect = setTimeout(connect, Math.min(1000 * 2 ** Math.min(failures++, 5), 30000)); };
  async function connect() {
    if (stopped || target.navigator?.onLine === false) return;
    clearTimeout(reconnect);
    const epoch = ++attempt;
    try {
      const ticket = await get('/api/realtime/stueberl/v2/ticket', barRealtimeV2TicketSchema, 'POST');
      if (stopped || epoch !== attempt) return;
      const url = new URL(ticket.path, target.location.href); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const current = new Socket(url, ['bonni.v2', 'ticket.' + ticket.ticket]); socket = current;
      current.onopen = () => { if (epoch !== attempt || stopped) return; connected = true; failures = 0; void state.online().catch(() => current.close()); };
      current.onmessage = event => {
        if (epoch !== attempt || stopped) return;
        try {
          const value = JSON.parse(event.data), parsed = value.type === 'cursor' ? realtimeCursorSchema.safeParse({ scope: value.scope, streamId: value.streamId, revision: value.revision }) : barOpenTabsNoticeSchema.safeParse(value);
          if (parsed.success) state.observe(parsed.data);
        } catch { /* Invalid metadata cannot modify App data. */ }
      };
      current.onerror = () => current.close(); current.onclose = () => { if (epoch === attempt && !stopped) retry(); };
    } catch { if (epoch === attempt) retry(); }
  }
  const offline = () => { attempt++; connected = false; clearTimeout(reconnect); state.offline(); const previous = socket; socket = undefined; previous?.close(); };
  const online = () => { attempt++; connected = false; state.offline(); const previous = socket; socket = undefined; previous?.close(); void connect(); };
  target.addEventListener('offline', offline); target.addEventListener('online', online);
  const poll = setInterval(() => { if (connected) void state.refresh().catch(() => socket?.close()); }, 30000);
  void connect();
  return { refresh: () => connected ? state.refresh() : Promise.resolve(null), close() { stopped = true; attempt++; controller.abort(); clearTimeout(reconnect); clearInterval(poll); state.close(); socket?.close(); target.removeEventListener('offline', offline); target.removeEventListener('online', online); } };
}
