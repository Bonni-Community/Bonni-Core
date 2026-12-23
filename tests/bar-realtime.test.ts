import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createBarRealtime } from '../apps/backend/dist/core/realtime/bar-realtime.js';

test('socket needs a single-use ticket bound to the browser origin and only emits invalidations', async () => {
  const realtime = createBarRealtime();
  const server = createServer();
  const dispose = realtime.attach(server);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = (server.address() as any).port;
  const ticket = realtime.issue('https://bonni.test');
  const connect = (origin: string) => new WebSocket(`ws://127.0.0.1:${port}${ticket.path}`,
    ['bonni.v1', 'ticket.' + ticket.ticket], { origin });
  try {
    const wrong = connect('https://foreign.test');
    await assert.rejects(once(wrong, 'open'), /403/);
    const client = connect('https://bonni.test');
    const initial = once(client, 'message'); await once(client, 'open');
    assert.deepEqual(JSON.parse(String((await initial)[0])), { type: 'invalidate', topic: 'stueberl.bar', revision: 0 });
    const next = once(client, 'message'); realtime.invalidate();
    assert.equal(JSON.parse(String((await next)[0])).revision, 1);
    const replay = connect('https://bonni.test');
    await assert.rejects(once(replay, 'open'), /403/);
    const closed = once(client, 'close'); client.send('not allowed');
    assert.equal((await closed)[0], 1008);
  } finally { dispose(); server.close(); }
});
