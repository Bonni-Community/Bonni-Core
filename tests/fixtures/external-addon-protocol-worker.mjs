// Test-only transport peer. Production always uses the mandatory OS launcher.
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
const mode = process.argv[2];
const input = createInterface({ input: process.stdin });
let job;
const send = value => process.stdout.write(JSON.stringify({ protocol: job.protocol, generation: job.generation,
  nonce: job.nonce, jobId: job.jobId, ...value }) + '\n');
input.on('line', line => {
  const frame = JSON.parse(line);
  if (frame.type === 'invoke') {
    job = frame;
    if (frame.request.kind === 'probe') {
      if (mode === 'probe-call') send({ type: 'call', callId: randomUUID(), capability: 'approved', input: {} });
      else send({ type: 'result', response: { kind: 'probe', ready: true } });
      return;
    }
    if (mode === 'hang') return;
    if (mode === 'stderr') { process.stderr.write('x'.repeat(20_000)); return; }
    if (mode === 'exit') { process.exit(1); return; }
    if (mode === 'output') { process.stdout.write('x'.repeat(200_000)); return; }
    if (mode === 'call' || mode === 'unapproved') { send({ type: 'call', callId: randomUUID(), capability: mode === 'call' ? 'approved' : 'database', input: { value: 7 } }); return; }
    if (mode === 'binding') { send({ type: 'result', nonce: '0'.repeat(64), response: { kind: 'service', output: {} } }); return; }
    if (mode === 'extra') { send({ type: 'result', response: { kind: 'http', status: 200, contentType: 'application/json', body: {}, headers: { 'set-cookie': 'evil' } } }); return; }
    send({ type: 'result', response: frame.request.kind === 'http'
      ? { kind: 'http', status: 200, contentType: 'application/json', body: frame.request }
      : { kind: 'service', output: frame.request.input } });
  } else if (frame.type === 'call-result') send({ type: 'result', response: { kind: 'service', output: frame.output } });
});
