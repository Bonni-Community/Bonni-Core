// Trusted, dependency-free bootstrap, mounted read-only by the OS launcher.
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const protocol = 'bonni.external-addon-frame/v1';
const write = process.stdout.write.bind(process.stdout);
for (const name of ['log', 'info', 'warn', 'error', 'debug']) console[name] = (..._args) => { process.stderr.write('EXTERNAL_ADDON_LOG\n'); };
let job, running = false, done = false;
const pending = new Map();
function send(value) {
  if (done) return;
  const message = JSON.stringify({ protocol, generation: job.generation, nonce: job.nonce, jobId: job.jobId, ...value });
  if (Buffer.byteLength(message) > job.maxOutputBytes) throw Error('OUTPUT_LIMIT');
  write(message + '\n');
}
function fail() {
  if (job && !done) { try { send({ type: 'failure', code: 'EXTERNAL_ADDON_EXECUTION_FAILED' }); } catch {} }
  done = true; process.exitCode = 1; input.close(); process.stdin.destroy();
}
process.on('uncaughtException', fail); process.on('unhandledRejection', fail);
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
let intake = 0;
input.on('line', async line => {
  try {
    intake += Buffer.byteLength(line);
    if (intake > 9 * 1024 * 1024 || line.length > 1024 * 1024) throw Error('INPUT_LIMIT');
    const frame = JSON.parse(line);
    if (!running) {
      running = true; job = frame;
      if (frame.protocol !== protocol || frame.type !== 'invoke' || frame.contractVersion !== 'bonni.external-addon/v1'
        || !Array.isArray(frame.capabilities) || frame.capabilities.length > 16
        || !Number.isSafeInteger(frame.maxOutputBytes) || frame.maxOutputBytes < 1 || frame.maxOutputBytes > 1024 * 1024
        || !/^\/addon\/[A-Za-z0-9_./-]+$/.test(process.argv[2] || '') || process.argv[2].split('/').includes('..')) throw Error('INVALID_JOB');
      const entry = await import(pathToFileURL(process.argv[2]).href);
      if (entry.contractVersion !== 'bonni.external-addon/v1' || typeof entry.handleRequest !== 'function') throw Error('CONTRACT_REQUIRED');
      if (frame.request?.kind === 'probe') {
        send({ type: 'result', response: { kind: 'probe', ready: true } }); done = true; input.close(); process.stdin.destroy(); return;
      }
      const capabilities = Object.freeze({ contractVersion: 'bonni.external-addon/v1',
        call(name, value) {
          if (done || !job.capabilities.includes(name) || pending.size >= 2) return Promise.reject(Error('EXTERNAL_ADDON_CAPABILITY_DENIED'));
          const callId = randomUUID();
          return new Promise((resolve, reject) => {
            pending.set(callId, { resolve, reject });
            try { send({ type: 'call', callId, capability: name, input: value }); } catch (error) { pending.delete(callId); reject(error); }
          });
        },
      });
      const response = await entry.handleRequest(frame.request, capabilities);
      if (pending.size) throw Error('UNAWAITED_CAPABILITY');
      send({ type: 'result', response }); done = true; input.close(); process.stdin.destroy();
    } else {
      if (frame.protocol !== protocol || frame.generation !== job.generation || frame.nonce !== job.nonce || frame.jobId !== job.jobId
        || !['call-result', 'call-failure'].includes(frame.type) || !pending.has(frame.callId)) throw Error('INVALID_REPLY');
      const call = pending.get(frame.callId); pending.delete(frame.callId);
      frame.type === 'call-result' ? call.resolve(frame.output) : call.reject(Error('EXTERNAL_ADDON_CAPABILITY_FAILED'));
    }
  } catch { fail(); }
});
