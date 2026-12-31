import { createServer } from 'node:http';
import { constants } from 'node:fs';
import { lstat, open, chmod, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createConnection } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import {
  captureAuthorizationRequestSchema, captureVerifiedActorSchema, captureLifecycleAuthorizationRequestSchema,
  captureLifecycleAuthorizationSchema, capturePublicWebRequestSchema, capturePublicWebResultSchema,
  captureModuleServiceRequestSchema, captureModuleServiceResultSchema, MAX_CAPTURE_DOCUMENT_JSON_BYTES,
} from '@bonni/capture-contracts';
import type { createCaptureProcessingAuthority } from './processing-authority-runtime.js';

const failure = (code: string, statusCode = 503) => Object.assign(new Error(code), { code, statusCode });
export function captureSocketPath(value: unknown): string {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.length > 100 || /[\x00-\x1f]/.test(value)) throw failure('CAPTURE_SOCKET_PATH_INVALID');
  return value;
}
/** Ancestor traversal and token opens never follow a symlink. Secrets remain
 * private regular files owned by this user or root; their contents are not logged. */
export async function assertCapturePrivateDirectory(directory: string) {
  let current = path.resolve(directory);
  for (;;) {
    const stat = await lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink() || ![0, process.geteuid?.()].includes(stat.uid)
      || (stat.mode & 0o022)) throw failure('CAPTURE_PRIVATE_DIRECTORY_REQUIRED');
    if (path.dirname(current) === current) break;
    current = path.dirname(current);
  }
}
export async function readCapturePrivateToken(file: string): Promise<string> {
  if (!file || !path.isAbsolute(file)) throw failure('CAPTURE_PRIVATE_TOKEN_REQUIRED');
  await assertCapturePrivateDirectory(path.dirname(file));
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || ![0, process.geteuid?.()].includes(stat.uid)
      || (stat.mode & 0o777) !== 0o600 || stat.size < 32 || stat.size > 4097) throw failure('CAPTURE_PRIVATE_TOKEN_REQUIRED');
    const token = (await handle.readFile('utf8')).trimEnd();
    if (!/^[\x21-\x7e]{32,4096}$/.test(token)) throw failure('CAPTURE_PRIVATE_TOKEN_REQUIRED');
    return token;
  } finally { await handle.close(); }
}

export function createCaptureCallbackAdmission() {
  const totals = { bytes: 0, large: 0, small: 0 };
  return Object.freeze({ snapshot: () => ({ ...totals }), reserve(bytes: number) {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > MAX_CAPTURE_DOCUMENT_JSON_BYTES) throw failure('CAPTURE_CALLBACK_TOO_LARGE', 413);
    const large = bytes > 512 * 1024;
    if (totals.bytes + bytes > MAX_CAPTURE_DOCUMENT_JSON_BYTES || large && totals.large >= 1 || !large && totals.small >= 8) throw failure('CAPTURE_CALLBACK_CAPACITY', 503);
    totals.bytes += bytes; large ? totals.large++ : totals.small++;
    let released = false;
    return () => { if (!released) { released = true; totals.bytes -= bytes; large ? totals.large-- : totals.small--; } };
  } });
}
const sharedAdmission = createCaptureCallbackAdmission();
/** Exported for paired-stream testing on platforms that forbid AF_UNIX bind. */
export function createCaptureCallbackHandler(token: string, authority: ReturnType<typeof createCaptureProcessingAuthority>, admission = sharedAdmission) {
  if (!/^[\x21-\x7e]{32,4096}$/.test(token)) throw failure('CAPTURE_CALLBACK_TOKEN_INVALID');
  const expected = Buffer.from('Bearer ' + token);
  return async (request: IncomingMessage, response: ServerResponse) => {
    let release: (() => void) | undefined, processing = false;
    const aborted = () => { if (!processing) release?.(); };
    request.once('aborted', aborted); response.once('close', aborted);
    const send = (status: number, body: unknown) => {
      if (response.destroyed) return;
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(body));
    };
    try {
      const actual = Buffer.from(request.headers.authorization ?? '');
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        request.resume(); send(401, { error: { code: 'CAPTURE_CALLBACK_TOKEN_REQUIRED', message: 'Capture callback authentication required.', statusCode: 401 } }); return;
      }
      if (request.method !== 'POST' || !['/internal/v1/authorize', '/internal/v1/lifecycle-authorize', '/internal/v1/public-web', '/internal/v1/module-service'].includes(request.url ?? '')) {
        request.resume(); send(404, { error: { code: 'CAPTURE_CALLBACK_NOT_FOUND', message: 'Capture callback unavailable.', statusCode: 404 } }); return;
      }
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) throw failure('CAPTURE_CALLBACK_INVALID', 400);
      const declared = request.headers['content-length'];
      const limit = ['/internal/v1/authorize', '/internal/v1/lifecycle-authorize'].includes(request.url!) ? 16_384 : MAX_CAPTURE_DOCUMENT_JSON_BYTES;
      if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > limit)) throw failure('CAPTURE_CALLBACK_TOO_LARGE', 413);
      release = admission.reserve(declared === undefined ? limit : Number(declared));
      const chunks: Buffer[] = []; let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > limit || declared !== undefined && size > Number(declared)) throw failure('CAPTURE_CALLBACK_TOO_LARGE', 413);
        chunks.push(Buffer.from(chunk));
      }
      if (declared !== undefined && size !== Number(declared)) throw failure('CAPTURE_CALLBACK_INVALID', 400);
      let input: unknown;
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw failure('CAPTURE_CALLBACK_INVALID', 400); }
      processing = true;
      let result: unknown;
      if (request.url === '/internal/v1/authorize') result = captureVerifiedActorSchema.parse(await authority.authorize(captureAuthorizationRequestSchema.parse(input)));
      else if (request.url === '/internal/v1/lifecycle-authorize') result = captureLifecycleAuthorizationSchema.parse(await authority.authorizeLifecycle(captureLifecycleAuthorizationRequestSchema.parse(input)));
      else if (request.url === '/internal/v1/public-web') result = capturePublicWebResultSchema.parse(await authority.readPublicWeb(capturePublicWebRequestSchema.parse(input)));
      else result = captureModuleServiceResultSchema.parse(await authority.invokeModuleService(captureModuleServiceRequestSchema.parse(input)));
      send(200, result);
    } catch (error) {
      const code = error instanceof Error && error.name === 'ZodError' ? 'CAPTURE_CALLBACK_INVALID'
        : /^CAPTURE_[A-Z0-9_]{1,140}$/.test(String((error as { code?: string })?.code)) ? (error as { code: string }).code : 'CAPTURE_AUTHORITY_UNAVAILABLE';
      const proposed = Number((error as { statusCode?: number })?.statusCode);
      const status = code === 'CAPTURE_CALLBACK_INVALID' ? 400 : proposed >= 400 && proposed <= 599 ? proposed : 503;
      send(status, { error: { code, message: 'Capture authority check failed.', statusCode: status } });
    } finally { processing = false; release?.(); request.off('aborted', aborted); response.off('close', aborted); }
  };
}
/** Remove only our unchanged, private, proven-stale socket. An active listener,
 * symlink, foreign file, or failed probe never permits unlink. */
export async function prepareCaptureCallbackSocket(socketPath: string) {
  let prior;
  try { prior = await lstat(socketPath); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  if (!prior.isSocket() || prior.isSymbolicLink() || prior.uid !== process.geteuid?.() || (prior.mode & 0o777) !== 0o600) throw failure('CAPTURE_SOCKET_PATH_OCCUPIED');
  const stale = await new Promise<boolean>((resolve, reject) => {
    const connection = createConnection(socketPath);
    connection.once('connect', () => { connection.destroy(); resolve(false); });
    connection.once('error', error => { connection.destroy(); (error as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? resolve(true) : reject(error); });
    connection.setTimeout(500, () => { connection.destroy(); resolve(false); });
  });
  if (!stale) throw failure('CAPTURE_SOCKET_ALREADY_ACTIVE');
  const current = await lstat(socketPath);
  if (!current.isSocket() || current.ino !== prior.ino || current.dev !== prior.dev || current.uid !== prior.uid || current.mode !== prior.mode) throw failure('CAPTURE_SOCKET_PATH_CHANGED');
  await unlink(socketPath);
}
/** There is no HTTP/TCP listener or generic method dispatcher. */
export async function startCaptureCoreCallback(socketPath: string, token: string, authority: ReturnType<typeof createCaptureProcessingAuthority>) {
  captureSocketPath(socketPath);
  await assertCapturePrivateDirectory(path.dirname(socketPath));
  await prepareCaptureCallbackSocket(socketPath);
  const server = createServer(createCaptureCallbackHandler(token, authority));
  server.requestTimeout = 240_000; server.headersTimeout = 10_000; server.maxRequestsPerSocket = 100;
  try {
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socketPath, () => { server.off('error', reject); resolve(); }); });
    await chmod(socketPath, 0o600);
  } catch (error) { server.close(); throw error; }
  let closing: Promise<void> | undefined;
  return Object.freeze({ close() {
    return closing ??= new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); });
  } });
}
