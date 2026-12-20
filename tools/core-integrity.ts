import { createPrivateKey, createPublicKey, type KeyObject, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync,
  realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORE_INTEGRITY_FILE, CORE_INTEGRITY_PENDING_FILE, buildCoreIntegrityPayload,
  coreIntegritySignatureBytes, ownCoreRoot, signCoreIntegrity, verifyCoreIntegritySync,
  type CoreIntegrityPayload,
} from '../apps/backend/dist/system/integrity/core-integrity.js';
import { CORE_INTEGRITY_TRUSTED_KEYS } from '../apps/backend/dist/system/integrity/core-integrity-trust.js';

const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;
const MAX_PRIVATE_KEY_BYTES = 64 * 1024;
const MAX_KEYSTORE_BYTES = 16 * 1024 * 1024;
const MAX_PASSWORD_BYTES = 4096;
const HELP = `Usage: node tools/core-integrity.ts prepare|verify|sign [options]

prepare  Write CORE-INTEGRITY.pending.json after the complete final build.
verify   Verify the runtime against the pinned release public keys.
sign     Sign an unchanged prepared payload using an existing release key.

Sign options (choose one):
  --private-key <external.pem> --key-id <pinned-release-key-id>
  --keystore <external.private.json> --password-stdin [--key-id <pinned-release-key-id>]

Secrets must be external, private regular files. Signing requires POSIX file permissions.
There is no key generation, key enrollment, trust override, or unsigned runtime mode.
`;

class CoreIntegrityCliError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

type TrustedKeys = NonNullable<NonNullable<Parameters<typeof verifyCoreIntegritySync>[1]>['trustedKeys']>;
export interface CoreIntegrityCliOptions {
  stdout?: (message: string) => unknown;
  stderr?: (message: string) => unknown;
  readPassword?: () => Promise<string>;
  /** Test seam; the executable always uses its own Core and compiled release trust. */
  root?: string;
  /** Test seam, deliberately unavailable as a command-line or environment option. */
  trustedKeys?: TrustedKeys;
}

type Command = { mode: 'prepare' } | { mode: 'verify' } | {
  mode: 'sign'; privateKey?: string; keystore?: string; keyId?: string; passwordStdin: boolean;
};

function fail(code: string): never { throw new CoreIntegrityCliError(code); }

function parseArgs(args: readonly string[]): Command | 'help' {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) return 'help';
  const [mode, ...rest] = args;
  if (mode === 'prepare' || mode === 'verify') {
    if (rest.length) fail('CORE_INTEGRITY_ARGUMENTS_INVALID');
    return { mode };
  }
  if (mode !== 'sign') fail('CORE_INTEGRITY_ARGUMENTS_INVALID');
  const flags = new Map<string, string>();
  let passwordStdin = false;
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === '--password-stdin') {
      if (passwordStdin) fail('CORE_INTEGRITY_ARGUMENTS_INVALID');
      passwordStdin = true;
    } else if (flag === '--private-key' || flag === '--keystore' || flag === '--key-id') {
      const value = rest[++index];
      if (!value || value.startsWith('--') || flags.has(flag)) fail('CORE_INTEGRITY_ARGUMENTS_INVALID');
      flags.set(flag, value);
    } else fail('CORE_INTEGRITY_ARGUMENTS_INVALID');
  }
  const privateKey = flags.get('--private-key');
  const keystore = flags.get('--keystore');
  const keyId = flags.get('--key-id');
  if ((!privateKey && !keystore) || (privateKey && keystore)
    || (privateKey && (!keyId || passwordStdin)) || (keystore && !passwordStdin)
    || (keyId !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u.test(keyId))) {
    fail('CORE_INTEGRITY_ARGUMENTS_INVALID');
  }
  return {
    mode, passwordStdin,
    ...(privateKey ? { privateKey } : {}), ...(keystore ? { keystore } : {}),
    ...(keyId ? { keyId } : {}),
  };
}

function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
}

/** Read through a non-following descriptor and cap allocation even if the file grows. */
function readRegularFile(file: string, maxBytes: number, secret: boolean, root: string): Buffer {
  if (secret && process.platform === 'win32') fail('CORE_INTEGRITY_SECRET_PLATFORM_UNSUPPORTED');
  let descriptor: number | undefined;
  let buffer: Buffer | undefined;
  try {
    const absolute = resolve(file);
    const observed = lstatSync(absolute);
    if (!observed.isFile() || observed.isSymbolicLink() || observed.nlink !== 1) {
      fail(secret ? 'CORE_INTEGRITY_SECRET_FILE_UNSAFE' : 'CORE_INTEGRITY_PREPARED_INVALID');
    }
    if (secret && isWithin(realpathSync(root), realpathSync(absolute))) fail('CORE_INTEGRITY_SECRET_INSIDE_CORE');
    descriptor = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(descriptor);
    if (!before.isFile() || before.nlink !== 1 || before.dev !== observed.dev || before.ino !== observed.ino) {
      fail(secret ? 'CORE_INTEGRITY_SECRET_FILE_UNSAFE' : 'CORE_INTEGRITY_PREPARED_INVALID');
    }
    if (secret && ((before.mode & 0o177) !== 0 || (before.mode & 0o7000) !== 0
      || (typeof process.getuid === 'function' && before.uid !== process.getuid() && before.uid !== 0))) {
      fail('CORE_INTEGRITY_SECRET_PERMISSIONS');
    }
    if (before.size <= 0 || before.size > maxBytes) fail(secret ? 'CORE_INTEGRITY_SECRET_SIZE' : 'CORE_INTEGRITY_PREPARED_INVALID');
    buffer = Buffer.alloc(maxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const bytes = readSync(descriptor, buffer, length, buffer.length - length, length);
      if (bytes === 0) break;
      length += bytes;
    }
    const after = fstatSync(descriptor);
    if (length > maxBytes || length !== before.size || before.size !== after.size
      || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
      || before.mode !== after.mode || after.nlink !== 1) {
      fail(secret ? 'CORE_INTEGRITY_SECRET_FILE_CHANGED' : 'CORE_INTEGRITY_PREPARED_INVALID');
    }
    return Buffer.from(buffer.subarray(0, length));
  } catch (error) {
    if (error instanceof CoreIntegrityCliError) throw error;
    throw new CoreIntegrityCliError(secret ? 'CORE_INTEGRITY_SECRET_FILE_UNSAFE' : 'CORE_INTEGRITY_PREPARED_INVALID');
  } finally {
    buffer?.fill(0);
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function atomicWrite(file: string, value: string): void {
  try {
    const existing = lstatSync(file);
    if (!existing.isFile() || existing.nlink !== 1) fail('CORE_INTEGRITY_OUTPUT_UNSAFE');
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  const temporary = `${file}.${process.pid}.${randomBytes(12).toString('hex')}.tmp`;
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    writeFileSync(descriptor, value, 'utf8');
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporary, file);
    if (process.platform !== 'win32') {
      const directory = openSync(dirname(file), constants.O_RDONLY | constants.O_DIRECTORY);
      try { fsyncSync(directory); } finally { closeSync(directory); }
    }
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
    try { unlinkSync(temporary); } catch (error) {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error;
    }
  }
}

function validatePassword(bytes: Buffer): string {
  if (bytes.length > MAX_PASSWORD_BYTES) fail('CORE_INTEGRITY_PASSWORD_INPUT_INVALID');
  const password = bytes.toString('utf8').replace(/\r?\n$/u, '');
  if (!password || password.includes('\n') || password.includes('\r') || password.includes('\0')
    || password.includes('\uFFFD') || password.length > 1024) fail('CORE_INTEGRITY_PASSWORD_INPUT_INVALID');
  return password;
}

async function readPasswordFromStdin(stderr: (message: string) => unknown): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) {
    const chunks: Buffer[] = [];
    let length = 0;
    try {
      for await (const chunk of input) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        length += bytes.length;
        if (length > MAX_PASSWORD_BYTES) fail('CORE_INTEGRITY_PASSWORD_INPUT_INVALID');
        chunks.push(Buffer.from(bytes));
      }
      const bytes = Buffer.concat(chunks);
      try { return validatePassword(bytes); } finally { bytes.fill(0); }
    } finally { for (const chunk of chunks) chunk.fill(0); }
  }
  stderr('Keystore-Passwort: ');
  const wasRaw = input.isRaw;
  return new Promise<string>((resolvePassword, reject) => {
    let bytes = Buffer.alloc(0);
    let finished = false;
    const cleanup = () => {
      input.off('data', onData);
      input.off('error', onError);
      input.off('end', onEnd);
      process.off('SIGINT', onAbort);
      process.off('SIGTERM', onAbort);
      process.off('SIGHUP', onAbort);
      input.setRawMode(wasRaw);
      input.pause();
      bytes.fill(0);
      stderr('\n');
    };
    const finish = (error?: Error, password?: string) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (error) reject(error); else resolvePassword(password!);
    };
    const onError = () => finish(new CoreIntegrityCliError('CORE_INTEGRITY_PASSWORD_INPUT_INVALID'));
    const onEnd = () => finish(new CoreIntegrityCliError('CORE_INTEGRITY_PASSWORD_INPUT_INVALID'));
    const onAbort = () => finish(new CoreIntegrityCliError('CORE_INTEGRITY_PASSWORD_INPUT_INTERRUPTED'));
    const onData = (chunk: Buffer | string) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      for (const byte of data) {
        if (byte === 3 || byte === 4 || byte === 27) { onAbort(); return; }
        if (byte === 10 || byte === 13) {
          try { finish(undefined, validatePassword(bytes)); } catch (error) { finish(error as Error); }
          return;
        }
        if (byte === 8 || byte === 127) {
          let start = bytes.length - 1;
          while (start > 0 && (bytes[start]! & 0xc0) === 0x80) start -= 1;
          bytes.fill(0, Math.max(0, start));
          bytes = bytes.subarray(0, Math.max(0, start));
        } else {
          if (byte === 0 || byte < 32 || bytes.length >= MAX_PASSWORD_BYTES) { onError(); return; }
          const previous = bytes;
          bytes = Buffer.concat([previous, Buffer.from([byte])]);
          previous.fill(0);
        }
      }
    };
    input.on('data', onData);
    input.on('error', onError);
    input.on('end', onEnd);
    process.on('SIGINT', onAbort);
    process.on('SIGTERM', onAbort);
    process.on('SIGHUP', onAbort);
    input.setRawMode(true);
    input.resume();
  });
}

interface UnlockedKeystoreKey { keyId: string; privateKey: KeyObject | null; privateKeyPem: string; }
interface UnlockedKeystore { keys: UnlockedKeystoreKey[]; }
interface KeystoreModule {
  unlockBonniKeystore(value: Buffer, password: string): Promise<UnlockedKeystore>;
  keyForScope(value: UnlockedKeystore, scope: string): UnlockedKeystoreKey;
}

function requirePinnedSigner(privateKey: KeyObject, keyId: string, trustedKeys: TrustedKeys): void {
  if (!Object.hasOwn(trustedKeys, keyId)) fail('CORE_INTEGRITY_SIGNER_NOT_TRUSTED');
  if (privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519') fail('CORE_INTEGRITY_SIGNER_INVALID');
  let expected: Buffer;
  try {
    const pinned = trustedKeys[keyId];
    if (!pinned) fail('CORE_INTEGRITY_SIGNER_NOT_TRUSTED');
    const publicKey = typeof pinned === 'string' || Buffer.isBuffer(pinned) ? createPublicKey(pinned) : pinned;
    if (publicKey.type !== 'public' || publicKey.asymmetricKeyType !== 'ed25519') fail('CORE_INTEGRITY_SIGNER_INVALID');
    expected = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  } catch (error) {
    if (error instanceof CoreIntegrityCliError) throw error;
    fail('CORE_INTEGRITY_SIGNER_INVALID');
  }
  const actual = createPublicKey(privateKey).export({ type: 'spki', format: 'der' }) as Buffer;
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) fail('CORE_INTEGRITY_SIGNER_KEY_MISMATCH');
}

async function withSigner<T>(command: Extract<Command, { mode: 'sign' }>, root: string,
  trustedKeys: TrustedKeys, readPassword: () => Promise<string>, action: (keyId: string, key: KeyObject) => T): Promise<T> {
  if (command.keyId && !Object.hasOwn(trustedKeys, command.keyId)) fail('CORE_INTEGRITY_SIGNER_NOT_TRUSTED');
  const secret = readRegularFile(command.privateKey ?? command.keystore!, command.privateKey ? MAX_PRIVATE_KEY_BYTES : MAX_KEYSTORE_BYTES, true, root);
  if (command.privateKey) {
    try {
      const key = createPrivateKey(secret);
      requirePinnedSigner(key, command.keyId!, trustedKeys);
      return action(command.keyId!, key);
    } finally { secret.fill(0); }
  }
  let unlocked: UnlockedKeystore | undefined;
  try {
    const moduleUrl = new URL('../apps/backend/scripts/signature-release/bonni-keystore.mjs', import.meta.url).href;
    const keystore = await import(moduleUrl) as KeystoreModule;
    const password = await readPassword();
    if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) fail('CORE_INTEGRITY_PASSWORD_INPUT_INVALID');
    unlocked = await keystore.unlockBonniKeystore(secret, password);
    const release = keystore.keyForScope(unlocked, 'release-set');
    if (!release.privateKey || (command.keyId && command.keyId !== release.keyId)) fail('CORE_INTEGRITY_SIGNER_KEY_MISMATCH');
    requirePinnedSigner(release.privateKey, release.keyId, trustedKeys);
    return action(release.keyId, release.privateKey);
  } finally {
    secret.fill(0);
    for (const entry of unlocked?.keys ?? []) { entry.privateKeyPem = ''; entry.privateKey = null; }
  }
}

function errorCode(error: unknown): string {
  if (error instanceof CoreIntegrityCliError) return error.code;
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    && /^(?:INTEGRITY|BONNI_KEYSTORE)_[A-Z_]+$/u.test(error.code)) return error.code;
  return 'CORE_INTEGRITY_COMMAND_FAILED';
}

export async function runCoreIntegrityCli(args: readonly string[], options: CoreIntegrityCliOptions = {}): Promise<number> {
  const stdout = options.stdout ?? ((message: string) => process.stdout.write(message));
  const stderr = options.stderr ?? ((message: string) => process.stderr.write(message));
  try {
    const command = parseArgs(args);
    if (command === 'help') { stdout(HELP); return 0; }
    const root = resolve(options.root ?? ownCoreRoot());
    const trustedKeys = options.trustedKeys ?? CORE_INTEGRITY_TRUSTED_KEYS;
    if (command.mode === 'verify') {
      const result = verifyCoreIntegritySync(root, { trustedKeys });
      stdout(JSON.stringify({ status: 'verified', version: result.version, keyId: result.keyId, files: result.files }) + '\n');
      return 0;
    }
    if (command.mode === 'prepare') {
      const payload = buildCoreIntegrityPayload(root);
      atomicWrite(resolve(root, CORE_INTEGRITY_PENDING_FILE), JSON.stringify(payload, null, 2) + '\n');
      stdout(JSON.stringify({ status: 'prepared', file: CORE_INTEGRITY_PENDING_FILE, version: payload.version, files: payload.files.length }) + '\n');
      return 0;
    }
    const preparedBytes = readRegularFile(resolve(root, CORE_INTEGRITY_PENDING_FILE), MAX_MANIFEST_BYTES, false, root);
    let prepared: CoreIntegrityPayload;
    try {
      const text = preparedBytes.toString('utf8');
      prepared = JSON.parse(text) as CoreIntegrityPayload;
      // Only accept the exact artifact produced by prepare, including unambiguous JSON.
      if (text !== JSON.stringify(prepared, null, 2) + '\n') fail('CORE_INTEGRITY_PREPARED_INVALID');
    }
    catch { fail('CORE_INTEGRITY_PREPARED_INVALID'); }
    finally { preparedBytes.fill(0); }
    const expected = coreIntegritySignatureBytes(buildCoreIntegrityPayload(root));
    const observed = coreIntegritySignatureBytes(prepared);
    if (expected.length !== observed.length || !timingSafeEqual(expected, observed)) fail('CORE_INTEGRITY_PREPARED_CHANGED');
    await withSigner(command, root, trustedKeys, options.readPassword ?? (() => readPasswordFromStdin(stderr)), (keyId, key) => {
      // Recheck after a potentially slow keystore unlock or password prompt.
      const current = coreIntegritySignatureBytes(buildCoreIntegrityPayload(root));
      if (current.length !== observed.length || !timingSafeEqual(current, observed)) fail('CORE_INTEGRITY_PREPARED_CHANGED');
      const signed = signCoreIntegrity(prepared, keyId, key);
      atomicWrite(resolve(root, CORE_INTEGRITY_FILE), JSON.stringify(signed, null, 2) + '\n');
      const result = verifyCoreIntegritySync(root, { trustedKeys });
      stdout(JSON.stringify({ status: 'signed', file: CORE_INTEGRITY_FILE, version: result.version, keyId: result.keyId, files: result.files }) + '\n');
    });
    return 0;
  } catch (error) {
    stderr(errorCode(error) + '\n');
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runCoreIntegrityCli(process.argv.slice(2));
}
