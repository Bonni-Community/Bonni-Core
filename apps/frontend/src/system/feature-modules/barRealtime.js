import { realtimeNoticeSchema, realtimeTicketSchema } from '@bonni/core-contracts';
// Runs in the trusted Core host. Bearer credentials never reach the app frame.
export function connectBarRealtime({ token, onInvalidate, fetcher = fetch, Socket = WebSocket }) {
  let stopped = false, socket, timer, failures = 0;
  const controller = new AbortController();
  const retry = () => {
    if (!stopped) timer = setTimeout(connect, Math.min(1000 * 2 ** Math.min(failures++, 5), 30000));
  };
  async function connect() {
    try {
      const response = await fetcher('/api/realtime/stueberl/ticket', { method: 'POST',
        headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
      if (response.status === 401 || response.status === 403 || response.status === 404) return;
      if (!response.ok) throw Error('ticket unavailable');
      const ticket = realtimeTicketSchema.parse(await response.json());
      if (stopped) return;
      const url = new URL(ticket.path, window.location.href); url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new Socket(url, ['bonni.v1', 'ticket.' + ticket.ticket]);
      socket.onopen = () => { failures = 0; };
      socket.onmessage = event => {
        try { const notice = realtimeNoticeSchema.safeParse(JSON.parse(event.data)); if (notice.success) onInvalidate(); } catch { /* malformed notice cannot modify app data */ }
      };
      socket.onerror = () => socket.close();
      socket.onclose = retry;
    } catch { retry(); }
  }
  void connect();
  return () => { stopped = true; controller.abort(); clearTimeout(timer); socket?.close(); };
}
