import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { launchAddonSandbox, type AddonSandboxLimits, type SpawnedSandbox } from './linux-sandbox.js';
import { boundedJson, EXTERNAL_ADDON_CONTRACT, EXTERNAL_ADDON_PROTOCOL, EXTERNAL_ADDON_MAX_JSON_BYTES,
  externalAddonError, externalAddonRequestSchema, externalAddonResponseSchema, externalAddonWorkerFrameSchema,
  type ExternalAddonRequest, type ExternalAddonResponse, type JsonValue } from './contracts.js';

export type ExternalAddonBrokerContext = Readonly<{ moduleKey: string; signal: AbortSignal; assertActive(): void }>;
export type ExternalAddonBroker = Readonly<Record<string, (input: JsonValue, context: ExternalAddonBrokerContext) => Promise<JsonValue>>>;
export type ExternalAddonHostLimits = Readonly<{ inputBytes: number; outputBytes: number; stderrBytes: number; deadlineMs: number; concurrency: number }>;
const defaults: ExternalAddonHostLimits = Object.freeze({ inputBytes: 64 * 1024, outputBytes: 256 * 1024, stderrBytes: 8192, deadlineMs: 5000, concurrency: 1 });
export type ExternalAddonHostOptions = {
  moduleKey: string; snapshotRoot: string; entry: string; bootstrapFile?: string;
  limits?: Partial<ExternalAddonHostLimits>; sandboxLimits?: Partial<AddonSandboxLimits>;
  /** Host-owned injection for transport tests or a reviewed OS launcher. */
  launch?: typeof launchAddonSandbox; broker?: ExternalAddonBroker;
};
export type ExternalAddonHost = Readonly<{
  ready(): Promise<void>;
  invoke(request: ExternalAddonRequest, options?: { signal?: AbortSignal }): Promise<ExternalAddonResponse>;
  dispose(): Promise<void>;
}>;
function hostLimits(input: Partial<ExternalAddonHostLimits> = {}): ExternalAddonHostLimits {
  const value = { ...defaults, ...input };
  const maxima = { inputBytes: EXTERNAL_ADDON_MAX_JSON_BYTES, outputBytes: EXTERNAL_ADDON_MAX_JSON_BYTES,
    stderrBytes: 64 * 1024, deadlineMs: 30_000, concurrency: 8 };
  for (const key of Object.keys(defaults) as Array<keyof ExternalAddonHostLimits>) {
    if (!Number.isSafeInteger(value[key]) || value[key] < 1 || value[key] > maxima[key]) throw externalAddonError('EXTERNAL_ADDON_LIMIT_INVALID');
  }
  return Object.freeze(value);
}
/** Module code is never imported here. Every invocation requires a new OS
 * sandbox. Identity and Core session tokens never enter its JSON frames. */
export function createExternalAddonHost(options: ExternalAddonHostOptions): ExternalAddonHost {
  const generation = randomUUID(), limits = hostLimits(options.limits);
  const launch = options.launch ?? launchAddonSandbox;
  const bootstrapFile = options.bootstrapFile ?? fileURLToPath(new URL('./bootstrap.mjs', import.meta.url));
  const broker = Object.freeze({ ...options.broker });
  if (Object.keys(broker).length > 16 || Object.entries(broker).some(([key, call]) => !/^[a-z][a-zA-Z0-9-]{0,63}$/.test(key) || typeof call !== 'function')) {
    throw externalAddonError('EXTERNAL_ADDON_BROKER_INVALID');
  }
  let disposed = false, verifiedReady = false, preparing: Promise<void> | undefined, closing: Promise<void> | undefined;
  type Job = { controller: AbortController; done: Promise<void>; sandbox?: SpawnedSandbox; cleanupFailed?: boolean; brokerWork: Set<Promise<unknown>> };
  const jobs = new Set<Job>();
  async function terminate(job: Job) {
    if (!job.sandbox) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all([job.sandbox.killTree('SIGKILL'), job.sandbox.closed]),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(externalAddonError('EXTERNAL_ADDON_TERMINATION_UNVERIFIED')), 2000); }),
      ]);
      await Promise.allSettled([...job.brokerWork]);
    } finally { if (timer) clearTimeout(timer); }
  }
  async function invoke(request: ExternalAddonRequest, callOptions: { signal?: AbortSignal } = {}): Promise<ExternalAddonResponse> {
    if (disposed) throw externalAddonError('EXTERNAL_ADDON_INACTIVE');
    if (!verifiedReady && request.kind !== 'probe') throw externalAddonError('EXTERNAL_ADDON_NOT_READY');
    if (jobs.size >= limits.concurrency) throw externalAddonError('EXTERNAL_ADDON_CAPACITY', 429);
    let value: ExternalAddonRequest;
    try { value = externalAddonRequestSchema.parse(boundedJson(request, limits.inputBytes)); }
    catch { throw externalAddonError('EXTERNAL_ADDON_INPUT_INVALID', 400); }
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    callOptions.signal?.addEventListener('abort', forwardAbort, { once: true });
    if (callOptions.signal?.aborted) controller.abort();
    const jobId = randomUUID(), nonce = randomBytes(32).toString('hex');
    const bound = { protocol: EXTERNAL_ADDON_PROTOCOL, generation, nonce, jobId };
    let active = true;
    const assertActive = () => { if (!active || disposed || controller.signal.aborted) throw externalAddonError('EXTERNAL_ADDON_CALL_REVOKED'); };
    const context: ExternalAddonBrokerContext = Object.freeze({ moduleKey: options.moduleKey, signal: controller.signal, assertActive });
    let resolveDone!: () => void;
    const done = new Promise<void>(resolve => { resolveDone = resolve; });
    const job: Job = { controller, done, brokerWork: new Set() }; jobs.add(job);
    let sandbox: SpawnedSandbox | undefined;
    const deadline = setTimeout(() => controller.abort(), limits.deadlineMs); deadline.unref();
    try {
      assertActive();
      sandbox = await launch({ snapshotRoot: options.snapshotRoot, entry: options.entry, bootstrapFile,
        limits: { ...options.sandboxLimits, wallTimeMs: limits.deadlineMs } });
      job.sandbox = sandbox;
      assertActive();
      const { child } = sandbox;
      const response = await new Promise<ExternalAddonResponse>((resolve, reject) => {
        let settled = false, bytes = 0, stderr = 0, text = '', calls = 0;
        const decoder = new StringDecoder('utf8');
        const pending = new Set<string>(), used = new Set<string>();
        const fail = (code: string) => { if (!settled) { settled = true; active = false; controller.abort(); reject(externalAddonError(code)); } };
        const send = (frame: unknown) => {
          if (settled || !active) return;
          let encoded: string;
          try { encoded = JSON.stringify(boundedJson(frame, limits.inputBytes)); } catch { fail('EXTERNAL_ADDON_INPUT_LIMIT'); return; }
          child.stdin.write(encoded + '\n', error => { if (error) fail('EXTERNAL_ADDON_TRANSPORT_FAILED'); });
        };
        const abort = () => fail('EXTERNAL_ADDON_CALL_REVOKED');
        controller.signal.addEventListener('abort', abort, { once: true });
        child.stdin.on('error', () => fail('EXTERNAL_ADDON_TRANSPORT_FAILED'));
        child.stdout.on('error', () => fail('EXTERNAL_ADDON_TRANSPORT_FAILED'));
        child.stderr.on('error', () => fail('EXTERNAL_ADDON_TRANSPORT_FAILED'));
        child.on('error', () => fail('EXTERNAL_ADDON_TRANSPORT_FAILED'));
        child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.length; if (stderr > limits.stderrBytes) fail('EXTERNAL_ADDON_STDERR_LIMIT'); });
        child.stdout.on('data', (chunk: Buffer) => {
          if (settled) return;
          bytes += chunk.length;
          if (bytes > limits.outputBytes) { fail('EXTERNAL_ADDON_OUTPUT_LIMIT'); return; }
          text += decoder.write(chunk);
          let boundary: number;
          while (!settled && (boundary = text.indexOf('\n')) >= 0) {
            const line = text.slice(0, boundary); text = text.slice(boundary + 1);
            let frame: ReturnType<typeof externalAddonWorkerFrameSchema.parse>;
            try { frame = externalAddonWorkerFrameSchema.parse(JSON.parse(line)); }
            catch { fail('EXTERNAL_ADDON_PROTOCOL_INVALID'); return; }
            if (frame.generation !== generation || frame.nonce !== nonce || frame.jobId !== jobId) { fail('EXTERNAL_ADDON_BINDING_INVALID'); return; }
            if (frame.type === 'failure') { fail('EXTERNAL_ADDON_EXECUTION_FAILED'); return; }
            if (frame.type === 'result') {
              if (pending.size || text.length || frame.response.kind !== value.kind) { fail('EXTERNAL_ADDON_PROTOCOL_INVALID'); return; }
              try { assertActive(); } catch { fail('EXTERNAL_ADDON_CALL_REVOKED'); return; }
              settled = true; active = false; controller.signal.removeEventListener('abort', abort);
              resolve(frame.response); return;
            }
            if (value.kind === 'probe' || ++calls > 8 || pending.size >= 2 || used.has(frame.callId) || !Object.hasOwn(broker, frame.capability)) { fail('EXTERNAL_ADDON_CAPABILITY_DENIED'); return; }
            used.add(frame.callId); pending.add(frame.callId);
            const work = Promise.resolve().then(() => { assertActive(); return broker[frame.capability]!(frame.input, context); }).then(result => {
              assertActive(); pending.delete(frame.callId);
              send({ ...bound, type: 'call-result', callId: frame.callId, output: boundedJson(result, limits.inputBytes) });
            }).catch(() => {
              pending.delete(frame.callId);
              if (settled) return;
              send({ ...bound, type: 'call-failure', callId: frame.callId, code: 'EXTERNAL_ADDON_CAPABILITY_FAILED' });
            });
            job.brokerWork.add(work); void work.finally(() => job.brokerWork.delete(work)).catch(() => undefined);
          }
        });
        void sandbox!.closed.then(() => fail('EXTERNAL_ADDON_WORKER_EXITED'), () => fail('EXTERNAL_ADDON_TRANSPORT_FAILED'));
        if (controller.signal.aborted) { abort(); return; }
        send({ ...bound, type: 'invoke', contractVersion: EXTERNAL_ADDON_CONTRACT, request: value,
          capabilities: value.kind === 'probe' ? [] : Object.keys(broker), maxOutputBytes: limits.outputBytes });
      });
      return externalAddonResponseSchema.parse(response);
    } finally {
      active = false; controller.abort(); clearTimeout(deadline);
      callOptions.signal?.removeEventListener('abort', forwardAbort);
      try { await terminate(job); jobs.delete(job); }
      catch { job.cleanupFailed = true; throw externalAddonError('EXTERNAL_ADDON_TERMINATION_UNVERIFIED'); }
      finally { resolveDone(); }
    }
  }
  return Object.freeze({ invoke,
    ready() {
      if (disposed) return Promise.reject(externalAddonError('EXTERNAL_ADDON_INACTIVE'));
      return preparing ??= invoke({ kind: 'probe' }).then(response => {
      if (response.kind !== 'probe' || !response.ready || disposed) throw externalAddonError('EXTERNAL_ADDON_NOT_READY');
      verifiedReady = true;
    }); },
    dispose() {
      disposed = true; verifiedReady = false;
      for (const job of jobs) job.controller.abort();
      if (closing) return closing;
      const operation = Promise.allSettled([...jobs].map(async job => {
        await job.done;
        if (!jobs.has(job)) return;
        try { await terminate(job); jobs.delete(job); }
        catch { throw externalAddonError('EXTERNAL_ADDON_TERMINATION_UNVERIFIED'); }
      })).then(results => {
        if (results.some(result => result.status === 'rejected')) throw externalAddonError('EXTERNAL_ADDON_TERMINATION_UNVERIFIED');
      });
      closing = operation;
      void operation.catch(() => { if (closing === operation) closing = undefined; });
      return operation;
    },
  });
}
