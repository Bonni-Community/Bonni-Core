import pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';

const client = new pg.Client({ connectionString: process.env.HOST_TEST_WRITER_URL, connectionTimeoutMillis: 1000 });
let timer, work = Promise.resolve(), stopping = false;
async function write() {
  await client.query("UPDATE core.records SET value='worker-online' WHERE id=1");
  await fs.writeFile(path.join(process.env.HOST_TEST_STORAGE, 'data.txt'), 'worker-online');
}
try {
  await client.connect(); await write();
  timer = setInterval(() => { if (!stopping) work = work.then(write); }, 40);
  process.send?.({ type: 'HOST_TEST_WRITER_READY' });
} catch { process.send?.({ type: 'HOST_TEST_WRITER_FAILED' }); process.exit(1); }
process.on('message', message => {
  if (message?.type !== 'BONNI_SUPERVISOR_SHUTDOWN' || stopping) return;
  stopping = true; clearInterval(timer);
  void work.then(() => client.end()).then(() => new Promise((resolve, reject) => {
    process.send({ type: 'BONNI_BACKEND_SHUTDOWN_COMPLETE', requestId: message.requestId }, error => error ? reject(error) : resolve());
  })).then(() => process.exit(0), () => process.exit(1));
});
process.on('disconnect', () => { if (!stopping) { stopping = true; clearInterval(timer); void work.finally(() => client.end()).finally(() => process.exit(1)); } });
