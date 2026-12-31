import { createHash, randomUUID } from 'node:crypto';
import { connect as connectSocket, type Socket } from 'node:net';
import ssh2, { type SFTPWrapper, type Stats, type FileEntryWithStats } from 'ssh2';
import { TransferClientError, type TransferConfig, type TransferEntry, type TransferTransport } from './transfer-contracts.js';
import { getTransferPath, normalizeTransferConfig, normalizeTransferPath, resolveTransferAddress } from './transfer-common.js';

const { Client } = ssh2;

type Address = { address: string; family: number };
export type SftpClientOptions = {
  lookup?: (hostname: string) => Promise<Address[]>;
  /** Fixture-only constructor injection, never taken from connection JSON. */
  testOnly?: { allowLoopback: boolean };
  timeoutMs?: number;
  maxFileBytes?: number;
  maxListEntries?: number;
  maxConcurrent?: number;
};
const fail = (code: ConstructorParameters<typeof TransferClientError>[0]): never => { throw new TransferClientError(code); };
const status = (error: unknown) => (error as { code?: string | number })?.code;
const isMissing = (error: unknown) => status(error) === 2 || status(error) === 'ENOENT';
function mapped(error: unknown): TransferClientError {
  if (error instanceof TransferClientError) return error;
  const code = status(error);
  return new TransferClientError(isMissing(error) ? 'TRANSFER_NOT_FOUND'
    : code === 3 || code === 'EACCES' || code === 'EPERM' ? 'TRANSFER_ACCESS_DENIED'
      : (error as { level?: string })?.level === 'client-authentication' ? 'TRANSFER_AUTH_FAILED'
        : code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ENETUNREACH' || code === 'EHOSTUNREACH'
          ? 'TRANSFER_NETWORK_FAILED' : 'TRANSFER_OPERATION_FAILED');
}
function bounded(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) return fail('TRANSFER_CONFIG_INVALID');
  return value;
}
function call<T>(work: (callback: (error: Error | undefined, value: T) => void) => unknown): Promise<T> {
  return new Promise((resolve, reject) => work((error, value) => error ? reject(error) : resolve(value)));
}
function done(work: (callback: (error?: Error | null) => void) => unknown): Promise<void> {
  return new Promise((resolve, reject) => work(error => error ? reject(error) : resolve()));
}
function file(stats: Stats): boolean { return Number.isInteger(stats.mode) && (stats.mode & 0o170000) === 0o100000; }
function directory(stats: Stats): boolean { return Number.isInteger(stats.mode) && (stats.mode & 0o170000) === 0o040000; }
function symlink(stats: Stats): boolean { return Number.isInteger(stats.mode) && (stats.mode & 0o170000) === 0o120000; }
function validStats(stats: Stats): void {
  if (!stats || !Number.isInteger(stats.mode)
    || file(stats) && (!Number.isSafeInteger(stats.size) || stats.size < 0)
    || stats.mtime !== undefined && (!Number.isSafeInteger(stats.mtime) || stats.mtime < 0 || !Number.isFinite(new Date(stats.mtime * 1000).getTime()))) fail('TRANSFER_RESPONSE_INVALID');
}
function sameStats(a: Stats, b: Stats): boolean { return a.mode === b.mode && a.size === b.size && a.mtime === b.mtime; }
function absolute(value: string): string {
  if (!value.startsWith('/') || value.includes('\\') || /[\u0000-\u001f\u007f]/u.test(value)
    || Buffer.byteLength(value, 'utf8') > 4096 || value !== '/' && value.endsWith('/')) return fail('TRANSFER_PATH_INVALID');
  if (value !== '/') normalizeTransferPath(value.slice(1));
  return value;
}

/** Password-only SFTP subsystem access. No shell, exec, forwarding or SSH agent. */
export function createSftpClientTransport(options: SftpClientOptions = {}): TransferTransport {
  const timeoutMs = bounded(options.timeoutMs, 15_000, 10, 120_000);
  const maxFileBytes = bounded(options.maxFileBytes, 25 * 1024 * 1024, 1, 100 * 1024 * 1024);
  const maxListEntries = bounded(options.maxListEntries, 5000, 1, 5000);
  const maxConcurrent = bounded(options.maxConcurrent, 4, 1, 16);
  let active = 0;
  async function operation<T>(input: TransferConfig, write: boolean, work: (sftp: SFTPWrapper, config: TransferConfig) => Promise<T>): Promise<T> {
    const config = normalizeTransferConfig(input);
    if (config.protocol !== 'sftp') return fail('TRANSFER_CONFIG_INVALID');
    if (write && config.readOnly) return fail('TRANSFER_READ_ONLY');
    if (active >= maxConcurrent) return fail('TRANSFER_BUSY');
    active++;
    const deadline = Date.now() + timeoutMs, client = new Client();
    let socket: Socket | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    let hostError: TransferClientError | undefined;
    let cancelled = false;
    const ensureActive = () => { if (cancelled || Date.now() >= deadline) fail('TRANSFER_TIMEOUT'); };
    try {
      const task = async () => {
        const address = await resolveTransferAddress(config.server, deadline, { lookup: options.lookup, testOnly: options.testOnly });
        ensureActive();
        socket = connectSocket({ host: address.address, port: config.port, family: address.family });
        socket.setNoDelay(true);
        socket.on('error', () => { /* The connection promise below receives the error. */ });
        const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
          let settled = false;
          const rejectOnce = (error: unknown) => { if (!settled) { settled = true; reject(hostError ?? mapped(error)); } };
          client.on('error', rejectOnce);
          client.on('close', () => rejectOnce(new TransferClientError('TRANSFER_NETWORK_FAILED')));
          socket!.once('error', rejectOnce);
          client.once('ready', () => {
            if (cancelled || Date.now() >= deadline) return rejectOnce(new TransferClientError('TRANSFER_TIMEOUT'));
            client.sftp((error, subsystem) => {
            if (error) return rejectOnce(error);
            if (!settled) { settled = true; resolve(subsystem); }
          }); });
          client.connect({ sock: socket!, username: config.credentials.username, password: config.credentials.password,
            readyTimeout: Math.max(1, deadline - Date.now()), tryKeyboard: false, authHandler: ['password'],
            hostVerifier: (key: Buffer) => {
              if (cancelled || Date.now() >= deadline) return false;
              const observed = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/u, '')}`;
              if (!config.hostFingerprint) {
                hostError = new TransferClientError('TRANSFER_HOST_KEY_REQUIRED', true, observed);
                return false;
              }
              if (observed !== config.hostFingerprint) {
                hostError = new TransferClientError('TRANSFER_HOST_KEY_MISMATCH'); return false;
              }
              return true;
            } });
        });
        ensureActive();
        sftp.on('error', () => { /* Pending SFTP requests are failed by ssh2. */ });
        return work(sftp, config);
      };
      return await Promise.race([task(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => { cancelled = true; reject(new TransferClientError('TRANSFER_TIMEOUT')); client.destroy(); socket?.destroy(); }, timeoutMs);
      })]);
    } catch (error) { throw hostError ?? mapped(error); }
    finally { cancelled = true; clearTimeout(timer); client.destroy(); socket?.destroy(); active--; }
  }
  async function checked(sftp: SFTPWrapper, config: TransferConfig, relative: string, parentOnly = false): Promise<{ path: string; stats: Stats }> {
    const target = absolute(getTransferPath(config, relative)), parts = target === '/' ? [] : target.slice(1).split('/');
    if (parentOnly) parts.pop();
    let current = '/', stats = await call<Stats>(callback => sftp.lstat('/', callback));
    validStats(stats);
    if (!directory(stats)) return fail('TRANSFER_PATH_INVALID');
    const rootResolved = await call<string>(callback => sftp.realpath('/', callback));
    if (absolute(rootResolved) !== '/') return fail('TRANSFER_PATH_INVALID');
    for (let index = 0; index < parts.length; index++) {
      current = current === '/' ? `/${parts[index]}` : `${current}/${parts[index]}`;
      stats = await call<Stats>(callback => sftp.lstat(current, callback)); validStats(stats);
      if (symlink(stats)) return fail('TRANSFER_SYMLINK_UNSUPPORTED');
      if (index < parts.length - 1 && !directory(stats)) return fail('TRANSFER_PATH_INVALID');
      const resolved = await call<string>(callback => sftp.realpath(current, callback));
      if (absolute(resolved) !== current) return fail('TRANSFER_PATH_INVALID');
    }
    if (parentOnly && !directory(stats)) return fail('TRANSFER_PATH_INVALID');
    return { path: target, stats };
  }
  async function absent(sftp: SFTPWrapper, path: string): Promise<void> {
    try { await call<Stats>(callback => sftp.lstat(path, callback)); }
    catch (error) { if (isMissing(error)) return; throw error; }
    return fail('TRANSFER_TARGET_EXISTS');
  }
  async function withHandle<T>(sftp: SFTPWrapper, open: () => Promise<Buffer>, work: (handle: Buffer) => Promise<T>): Promise<T> {
    const handle = await open();
    if (!Buffer.isBuffer(handle) || !handle.length || handle.length > 256) return fail('TRANSFER_RESPONSE_INVALID');
    let failed = false;
    try { return await work(handle); }
    catch (error) { failed = true; throw error; }
    finally { const closed = done(callback => sftp.close(handle, callback)); if (failed) await closed.catch(() => undefined); else await closed; }
  }
  async function entries(sftp: SFTPWrapper, path: string, relative: string): Promise<TransferEntry[]> {
    return withHandle(sftp, () => call<Buffer>(callback => sftp.opendir(path, callback)), async handle => {
      const result: TransferEntry[] = [], seen = new Set<string>(); let batches = 0, outputBytes = 0;
      while (true) {
        const batch = await call<FileEntryWithStats[] | false>(callback => sftp.readdir(handle, callback as (error: Error | undefined, list: FileEntryWithStats[]) => void))
          .catch(error => { if (status(error) === 1) return false as const; throw error; });
        if (batch === false) break;
        // ssh2 filters '.' and '..' before invoking this callback. A valid
        // server batch containing only those entries therefore becomes [].
        if (!Array.isArray(batch) || ++batches > maxListEntries + 2) return fail('TRANSFER_RESPONSE_INVALID');
        for (const entry of batch) {
          if (!entry || typeof entry.filename !== 'string') return fail('TRANSFER_RESPONSE_INVALID');
          if (entry.filename === '.' || entry.filename === '..') continue;
          if (entry.filename.includes('/')) return fail('TRANSFER_PATH_INVALID');
          const name = normalizeTransferPath(entry.filename, { allowEmpty: false });
          if (seen.has(name)) return fail('TRANSFER_RESPONSE_INVALID'); seen.add(name);
          if (seen.size > maxListEntries || (outputBytes += Buffer.byteLength(name, 'utf8') + 128) > 2 * 1024 * 1024) return fail('TRANSFER_OUTPUT_LIMIT');
          validStats(entry.attrs);
          if (!symlink(entry.attrs) && !file(entry.attrs) && !directory(entry.attrs)) return fail('TRANSFER_RESPONSE_INVALID');
          result.push({ name, path: relative ? `${relative}/${name}` : name, type: symlink(entry.attrs) ? 'symlink' : directory(entry.attrs) ? 'directory' : 'file',
            size: Number.isSafeInteger(entry.attrs.size) && entry.attrs.size >= 0 ? entry.attrs.size : 0,
            modifiedAt: entry.attrs.mtime === undefined ? null : new Date(entry.attrs.mtime * 1000).toISOString() });
        }
      }
      return result.sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || a.name.localeCompare(b.name));
    });
  }
  return {
    async health() { return { available: true, client: 'sftp', version: null }; },
    async probe(config) {
      await operation(config, false, async (sftp, current) => { const root = await checked(sftp, current, ''); if (!directory(root.stats)) fail('TRANSFER_PATH_INVALID'); });
      return { ok: true, checkedAt: new Date().toISOString() };
    },
    async list(config, input) {
      const relative = normalizeTransferPath(input);
      return operation(config, false, async (sftp, current) => { const target = await checked(sftp, current, relative); if (!directory(target.stats)) fail('TRANSFER_PATH_INVALID'); return entries(sftp, target.path, relative); });
    },
    async download(config, input) {
      const relative = normalizeTransferPath(input, { allowEmpty: false });
      return operation(config, false, async (sftp, current) => {
        const target = await checked(sftp, current, relative); if (!file(target.stats)) return fail('TRANSFER_PATH_INVALID');
        if (target.stats.size > maxFileBytes) return fail('TRANSFER_FILE_TOO_LARGE');
        return withHandle(sftp, () => call<Buffer>(callback => sftp.open(target.path, 'r', callback)), async handle => {
          const initial = await call<Stats>(callback => sftp.fstat(handle, callback)); validStats(initial);
          if (!file(initial) || !sameStats(initial, target.stats)) return fail('TRANSFER_PRECONDITION_FAILED');
          const chunks: Buffer[] = []; let position = 0;
          while (position < initial.size) {
            const buffer = Buffer.alloc(Math.min(32 * 1024, initial.size - position));
            const bytes = await new Promise<number>((resolve, reject) => sftp.read(handle, buffer, 0, buffer.length, position, (error, count) => error ? reject(error) : resolve(count)));
            if (!Number.isInteger(bytes) || bytes < 1 || bytes > buffer.length) return fail('TRANSFER_RESPONSE_INVALID');
            chunks.push(buffer.subarray(0, bytes)); position += bytes;
          }
          const extra = Buffer.alloc(1);
          const trailing = await new Promise<number>((resolve, reject) => sftp.read(handle, extra, 0, 1, position, (error, count) => error ? reject(error) : resolve(count)));
          const final = await call<Stats>(callback => sftp.fstat(handle, callback)); validStats(final);
          if (trailing !== 0 || !sameStats(initial, final)) return fail('TRANSFER_PRECONDITION_FAILED');
          return Buffer.concat(chunks, position);
        });
      });
    },
    async upload(config, input, data) {
      const relative = normalizeTransferPath(input, { allowEmpty: false });
      if (!(data instanceof Uint8Array) || data.byteLength > maxFileBytes) return fail('TRANSFER_FILE_TOO_LARGE');
      await operation(config, true, async (sftp, current) => {
        const target = await checked(sftp, current, relative, true); await absent(sftp, target.path);
        const staging = absolute(`${target.path.slice(0, target.path.lastIndexOf('/') + 1)}.bonni-upload-${randomUUID()}`);
        let created = false;
        try {
          await withHandle(sftp, async () => {
            const handle = await call<Buffer>(callback => sftp.open(staging, 'wx', { mode: 0o600 }, callback)); created = true; return handle;
          }, async handle => {
            const bytes = Buffer.from(data);
            for (let position = 0; position < bytes.length; position += 32 * 1024) {
              const length = Math.min(32 * 1024, bytes.length - position);
              await done(callback => sftp.write(handle, bytes, position, length, position, callback));
            }
            const stat = await call<Stats>(callback => sftp.fstat(handle, callback)); validStats(stat);
            if (!file(stat) || stat.size !== bytes.length) fail('TRANSFER_PRECONDITION_FAILED');
          });
          await checked(sftp, current, relative, true); await absent(sftp, target.path);
          await done(callback => sftp.rename(staging, target.path, callback)); created = false;
        } finally {
          // Only the exclusively created UUID staging file is eligible for
          // cleanup. Never unlink the requested final path after a failure.
          if (created) await done(callback => sftp.unlink(staging, callback)).catch(() => undefined);
        }
      });
    },
    async mkdir(config, input) {
      const relative = normalizeTransferPath(input, { allowEmpty: false });
      await operation(config, true, async (sftp, current) => { const target = await checked(sftp, current, relative, true); await absent(sftp, target.path); await done(callback => sftp.mkdir(target.path, { mode: 0o700 }, callback)); });
    },
    async rename(config, from, to) {
      const source = normalizeTransferPath(from, { allowEmpty: false }), target = normalizeTransferPath(to, { allowEmpty: false });
      if (source === target || target.startsWith(`${source}/`)) return fail('TRANSFER_PATH_INVALID');
      await operation(config, true, async (sftp, current) => {
        const origin = await checked(sftp, current, source), destination = await checked(sftp, current, target, true);
        if (!file(origin.stats) && !directory(origin.stats)) return fail('TRANSFER_PATH_INVALID');
        await absent(sftp, destination.path);
        // SFTPv3 RENAME fails when the destination exists. Never use the
        // OpenSSH POSIX-rename extension, which intentionally overwrites.
        await done(callback => sftp.rename(origin.path, destination.path, callback));
      });
    },
    async remove(config, input, kind) {
      const relative = normalizeTransferPath(input, { allowEmpty: false });
      if (kind !== 'file' && kind !== 'directory') return fail('TRANSFER_PATH_INVALID');
      await operation(config, true, async (sftp, current) => {
        const target = await checked(sftp, current, relative);
        if (kind === 'directory') {
          if (!directory(target.stats)) return fail('TRANSFER_PATH_INVALID');
          if ((await entries(sftp, target.path, relative)).length) return fail('TRANSFER_DIRECTORY_NOT_EMPTY');
          // RMDIR is non-recursive and must fail if another client adds data.
          await done(callback => sftp.rmdir(target.path, callback));
        } else {
          if (!file(target.stats)) return fail('TRANSFER_PATH_INVALID');
          await done(callback => sftp.unlink(target.path, callback));
        }
      });
    },
  };
}

export const sftpClientTransport = createSftpClientTransport();
