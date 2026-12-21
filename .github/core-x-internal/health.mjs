// A read-only local HTTP probe. It does not import application/database code,
// mutate the image or manufacture a new integrity reference.
import { request } from 'node:http';
const status = await new Promise(resolve => {
  const probe = request({ host: '127.0.0.1', port: 3110, path: '/api/health/local-update-ready', method: 'GET', timeout: 3500 }, response => {
    const chunks = [];
    let length = 0;
    response.on('data', chunk => {
      length += chunk.length;
      if (length > 64 * 1024) { response.destroy(); resolve(false); }
      else chunks.push(chunk);
    });
    response.once('error', () => resolve(false));
    response.once('end', () => {
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(response.statusCode === 200 && value.ok === true && value.state === 'ready'
          && value.database?.ready === true && value.modules?.counts?.error === 0 && value.runtime?.version === process.env.BONNI_CORE_IMAGE_VERSION);
      } catch { resolve(false); }
    });
  });
  probe.once('timeout', () => { probe.destroy(); resolve(false); });
  probe.once('error', () => resolve(false));
  probe.end();
});
process.exitCode = status ? 0 : 1;
