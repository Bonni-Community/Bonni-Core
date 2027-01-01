import {
  createHash,
  createPrivateKey,
  createPublicKey,
  KeyObject,
  sign,
  verify,
  type KeyLike,
} from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_INTEGRITY_TRUSTED_KEYS } from './core-integrity-trust.js';
import { canonicalAuthorization, parseRuntimeAuthorization, verifyBuildAuthorization, verifyRuntimeAuthorization, type CoreRuntimeAuthorization, type CoreBuildAuthorization } from './core-build-authorization.js';

export const CORE_INTEGRITY_FILE = 'CORE-INTEGRITY.json';
export const CORE_INTEGRITY_PENDING_FILE = 'CORE-INTEGRITY.pending.json';
export const CORE_INTEGRITY_SCHEMA = 'bonni.core-integrity/v1' as const;

/** Fixed verifier policy: a signed document cannot reduce the protected area. */
export const CORE_INTEGRITY_ROOTS = Object.freeze([
  'apps/api/dist',
  'apps/backend/dist',
  'packages/contracts/dist',
  'packages/http/dist',
  'packages/sdk/dist',
  'apps/backend/public/system',
  'apps/frontend/dist',
  'apps/backend/scripts',
  'apps/backend/prisma',
  'apps/backend/ops',
  'apps/api/src',
  'apps/backend/src',
  'apps/frontend/src',
  'packages/contracts/src',
  'packages/http/src',
  'packages/sdk/src',
  'node_modules',
] as const);

export const CORE_INTEGRITY_OPTIONAL_ROOTS = Object.freeze([
  // Present in the managed Core-x image. Desktop distributions need not ship
  // deployment tooling; any present managed profile bytes are always covered.
  'deploy/core-x/update',
  'apps/api/node_modules',
  'apps/backend/node_modules',
  'apps/frontend/node_modules',
  'packages/contracts/node_modules',
  'packages/http/node_modules',
  'packages/sdk/node_modules',
] as const);

export const CORE_INTEGRITY_FIXED_FILES = Object.freeze([
  'package.json',
  'package-lock.json',
  'apps/api/package.json',
  'apps/backend/package.json',
  'apps/frontend/package.json',
  'packages/contracts/package.json',
  'packages/http/package.json',
  'packages/sdk/package.json',
  'apps/APP-INSTALL-TRUST.json',
  'apps/MODULE-EXECUTION-POLICY.json',
  'tsconfig.base.json',
  'apps/api/tsconfig.json',
  'apps/backend/tsconfig.json',
  'apps/frontend/tsconfig.json',
  'packages/contracts/tsconfig.json',
  'packages/http/tsconfig.json',
  'packages/sdk/tsconfig.json',
  'apps/backend/prisma.config.ts',
  'apps/frontend/vite.config.js',
] as const);

const WORKSPACE_DIRECTORIES = Object.freeze([
  'apps/api', 'apps/backend', 'apps/frontend', 'packages/contracts', 'packages/http', 'packages/sdk',
] as const);
const ALL_ROOTS: readonly string[] = [...CORE_INTEGRITY_ROOTS, ...CORE_INTEGRITY_OPTIONAL_ROOTS];
const MAX_ENTRIES = 100_000;
const MAX_TREE_NODES = 200_000;
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;
const MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
const HASH_CHUNK_BYTES = 1024 * 1024;
const MAX_PATH_LENGTH = 4096;
const MAX_PATH_DEPTH = 128;
const MAX_PACKAGE_BYTES = 1024 * 1024;
const SIGNATURE_DOMAIN = `${CORE_INTEGRITY_SCHEMA}\n`;

export interface CoreIntegrityFileEntry {
  path: string;
  type: 'file';
  size: number;
  sha256: string;
  executable?: boolean;
}

export interface CoreIntegritySymlinkEntry {
  path: string;
  type: 'symlink';
  target: string;
}

export type CoreIntegrityEntry = CoreIntegrityFileEntry | CoreIntegritySymlinkEntry;

export interface CoreIntegrityPayload {
  schema: typeof CORE_INTEGRITY_SCHEMA;
  product: 'bonni-core';
  line: 'x';
  version: string;
  platform: string;
  arch: string;
  nodeMajor: number;
  files: CoreIntegrityEntry[];
}

export interface CoreIntegrityDelegation {
  schema: 'bonni.core-runtime-delegation/v1';
  authorization: CoreRuntimeAuthorization;
  repository: 'Bonni-Community/Bonni-Core';
  workflow: '.github/workflows/core-delegated-publish.yml';
  sourceCommit: string;
  sourceInventorySha256: string;
  runId: string;
  runAttempt: string;
  requestId: string;
}

export interface SignedCoreIntegrity {
  payload: CoreIntegrityPayload;
  keyId: string;
  signature: string;
  delegation?: CoreIntegrityDelegation;
}

export type CoreIntegritySignedManifest = SignedCoreIntegrity;

export interface CoreIntegrityVerification {
  root: string;
  version: string;
  keyId: string;
  files: number;
  bytes: number;
}

export interface CoreIntegrityVerifyOptions {
  /** Explicit injection is for signing tools/tests, never populated from disk or ENV. */
  trustedKeys?: Readonly<Record<string, string | Buffer | KeyObject>>;
  expectedVersion?: string;
}

export class CoreIntegrityError extends Error {
  constructor(public readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'CoreIntegrityError';
  }
}

function fail(code: string, message: string): never {
  throw new CoreIntegrityError(`INTEGRITY_${code}`, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function exactKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
  const allowed = new Set([...required, ...optional]);
  if (required.some((key) => !Object.hasOwn(value, key)) || Object.keys(value).some((key) => !allowed.has(key))) {
    fail('MANIFEST_INVALID', 'Unexpected or missing manifest properties.');
  }
}

function validatePath(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH
    || value.normalize('NFC') !== value || value.includes('\\') || path.posix.isAbsolute(value)
    || path.win32.isAbsolute(value) || /[\x00-\x1f\x7f<>:"|?*]/u.test(value)) {
    fail('PATH', 'Unsafe inventory path.');
  }
  const parts = value.split('/');
  if (parts.length > MAX_PATH_DEPTH || parts.some((part) => part === '' || part === '.' || part === '..'
    || /[. ]$/u.test(part) || part.trim() !== part)) {
    fail('PATH', 'Unsafe inventory path component.');
  }
}

function isBelow(candidate: string, parent: string): boolean {
  return candidate === parent || candidate.startsWith(`${parent}/`);
}

function isProtectedPath(candidate: string): boolean {
  return (CORE_INTEGRITY_FIXED_FILES as readonly string[]).includes(candidate)
    || ALL_ROOTS.some((root) => candidate.startsWith(`${root}/`));
}

function isDependencyPath(candidate: string): boolean {
  return isBelow(candidate, 'node_modules')
    || CORE_INTEGRITY_OPTIONAL_ROOTS.some((root) => isBelow(candidate, root));
}

/** Also rejects directory-component aliases such as Foo/a and foo/b. */
function registerPath(candidate: string, aliases: Map<string, string>): void {
  validatePath(candidate);
  const parts = candidate.split('/');
  for (let index = 1; index <= parts.length; index += 1) {
    const prefix = parts.slice(0, index).join('/');
    const folded = prefix.toLowerCase();
    const previous = aliases.get(folded);
    if (previous !== undefined && previous !== prefix) fail('PATH', `Case-alias paths: ${previous} / ${prefix}.`);
    aliases.set(folded, prefix);
  }
}

function validateLinkTarget(value: unknown): asserts value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PATH_LENGTH
    || value.includes('\\') || /[\x00-\x1f\x7f]/u.test(value)
    || path.posix.isAbsolute(value) || path.win32.isAbsolute(value) || /^[a-zA-Z]:/u.test(value)) {
    fail('PATH', 'Unsafe dependency-link target.');
  }
}

function validVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128
    && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/u.test(value);
}

/** JSON.parse alone silently accepts repeated keys; signed metadata must not. */
function parseStrictJson(bytes: Buffer, displayName: string): unknown {
  let source: string;
  let parsed: unknown;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    parsed = JSON.parse(source);
  } catch { return fail('MANIFEST_INVALID', `${displayName} is not valid UTF-8 JSON.`); }
  const containers: Array<{ object: boolean; expectingKey: boolean; keys: Set<string> }> = [];
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]/gu;
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    const current = containers.at(-1);
    if (token === '{' || token === '[') {
      if (containers.length >= MAX_PATH_DEPTH) fail('LIMIT', `${displayName} nesting is too deep.`);
      containers.push({ object: token === '{', expectingKey: token === '{', keys: new Set<string>() });
    } else if (token === '}' || token === ']') {
      containers.pop();
    } else if (token === ',' && current?.object) {
      current.expectingKey = true;
    } else if (token.startsWith('"') && current?.object && current.expectingKey) {
      const key = JSON.parse(token) as string;
      if (current.keys.has(key)) fail('MANIFEST_INVALID', `${displayName} contains duplicate object keys.`);
      current.keys.add(key);
      current.expectingKey = false;
    }
  }
  return parsed;
}

/** Rebuild each object in one documented property order, with no manifest-selected policy. */
function canonicalPayload(value: unknown): CoreIntegrityPayload {
  if (!isRecord(value)) fail('MANIFEST_INVALID', 'Payload must be an object.');
  exactKeys(value, ['schema', 'product', 'line', 'version', 'platform', 'arch', 'nodeMajor', 'files']);
  if (value.schema !== CORE_INTEGRITY_SCHEMA || value.product !== 'bonni-core' || value.line !== 'x') {
    fail('PROFILE', 'The manifest is not a Bonni Core x integrity manifest.');
  }
  if (!validVersion(value.version) || typeof value.platform !== 'string' || !/^[a-z0-9_]{1,32}$/u.test(value.platform)
    || typeof value.arch !== 'string' || !/^[a-z0-9_]{1,32}$/u.test(value.arch)
    || !Number.isSafeInteger(value.nodeMajor) || (value.nodeMajor as number) < 1 || (value.nodeMajor as number) > 999) {
    fail('MANIFEST_INVALID', 'Invalid release or runtime metadata.');
  }
  if (!Array.isArray(value.files) || value.files.length === 0 || value.files.length > MAX_ENTRIES) {
    fail('LIMIT', 'Invalid inventory entry count.');
  }
  let bytes = 0;
  let previousPath = '';
  const aliases = new Map<string, string>();
  const files: CoreIntegrityEntry[] = value.files.map((entry: unknown) => {
    if (!isRecord(entry)) fail('MANIFEST_INVALID', 'Inventory entries must be objects.');
    validatePath(entry.path);
    if (!isProtectedPath(entry.path)) fail('PATH', `Path outside the fixed Core profile: ${entry.path}.`);
    if (entry.path <= previousPath) fail('PATH', 'Inventory paths must be unique and strictly sorted.');
    previousPath = entry.path;
    registerPath(entry.path, aliases);
    if (entry.type === 'file') {
      exactKeys(entry, ['path', 'type', 'size', 'sha256'], ['executable']);
      if (!Number.isSafeInteger(entry.size) || (entry.size as number) < 0 || (entry.size as number) > MAX_FILE_BYTES
        || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.sha256)
        || (Object.hasOwn(entry, 'executable') && typeof entry.executable !== 'boolean')) {
        fail('MANIFEST_INVALID', `Invalid file metadata: ${entry.path}.`);
      }
      bytes += entry.size as number;
      if (bytes > MAX_TOTAL_BYTES) fail('LIMIT', 'Core inventory exceeds the total byte limit.');
      return {
        path: entry.path, type: 'file', size: entry.size as number, sha256: entry.sha256,
        ...(Object.hasOwn(entry, 'executable') ? { executable: entry.executable as boolean } : {}),
      };
    }
    if (entry.type === 'symlink') {
      exactKeys(entry, ['path', 'type', 'target']);
      if (!isDependencyPath(entry.path)) fail('PATH', 'Links are allowed only inside dependency trees.');
      validateLinkTarget(entry.target);
      return { path: entry.path, type: 'symlink', target: entry.target };
    }
    return fail('MANIFEST_INVALID', 'Unsupported inventory entry type.');
  });
  for (const required of CORE_INTEGRITY_FIXED_FILES) {
    if (!files.some((entry) => entry.path === required && entry.type === 'file')) {
      fail('MANIFEST_INVALID', `Required Core metadata is absent: ${required}.`);
    }
  }
  return {
    schema: CORE_INTEGRITY_SCHEMA, product: 'bonni-core', line: 'x', version: value.version,
    platform: value.platform, arch: value.arch, nodeMajor: value.nodeMajor as number, files,
  };
}

export function coreIntegritySignatureBytes(payload: CoreIntegrityPayload): Buffer {
  const bytes = Buffer.from(`${SIGNATURE_DOMAIN}${JSON.stringify(canonicalPayload(payload))}`, 'utf8');
  if (bytes.length > MAX_MANIFEST_BYTES) fail('LIMIT', 'Canonical payload exceeds the manifest limit.');
  return bytes;
}

function canonicalDelegation(value: unknown): CoreIntegrityDelegation {
  if (!isRecord(value)) fail('AUTHORIZATION', 'A durable runtime delegation is required.');
  exactKeys(value, ['schema', 'authorization', 'repository', 'workflow', 'sourceCommit', 'sourceInventorySha256', 'runId', 'runAttempt', 'requestId']);
  if (value.schema !== 'bonni.core-runtime-delegation/v1' || value.repository !== 'Bonni-Community/Bonni-Core'
    || value.workflow !== '.github/workflows/core-delegated-publish.yml'
    || typeof value.sourceCommit !== 'string' || !/^[a-f0-9]{40}$/u.test(value.sourceCommit)
    || typeof value.sourceInventorySha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(value.sourceInventorySha256)
    || typeof value.runId !== 'string' || !/^[1-9][0-9]{0,19}$/u.test(value.runId)
    || typeof value.runAttempt !== 'string' || !/^[1-9][0-9]{0,9}$/u.test(value.runAttempt)
    || typeof value.requestId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value.requestId)) fail('AUTHORIZATION', 'Invalid durable runtime delegation scope.');
  let authorization: CoreRuntimeAuthorization;
  try { authorization = parseRuntimeAuthorization(value.authorization); } catch { return fail('AUTHORIZATION', 'Invalid durable runtime certificate.'); }
  return { schema: 'bonni.core-runtime-delegation/v1', authorization, repository: value.repository, workflow: value.workflow,
    sourceCommit: value.sourceCommit, sourceInventorySha256: value.sourceInventorySha256, runId: value.runId, runAttempt: value.runAttempt, requestId: value.requestId };
}

export function coreDelegatedIntegritySignatureBytes(payload: CoreIntegrityPayload, delegation: CoreIntegrityDelegation): Buffer {
  const bytes = Buffer.from('bonni.core-integrity-delegated/v1\n' + canonicalAuthorization({ payload: canonicalPayload(payload), delegation: canonicalDelegation(delegation) }));
  if (bytes.length > MAX_MANIFEST_BYTES) fail('LIMIT', 'Canonical delegated payload exceeds the manifest limit.');
  return bytes;
}

/** A bounded live CI grant and a separate durable source-scoped artifact authority are both required. */
export function signDelegatedCoreIntegrity(payload: CoreIntegrityPayload, keyId: string, privateKey: KeyLike,
  delegation: CoreIntegrityDelegation, liveBuildAuthorization: unknown,
  options: { trustedKeys?: CoreIntegrityVerifyOptions['trustedKeys']; now?: Date } = {}): SignedCoreIntegrity {
  validateKeyId(keyId);
  const canonical = canonicalPayload(payload), durable = canonicalDelegation(delegation);
  const target = { trustedKeys: options.trustedKeys ?? CORE_INTEGRITY_TRUSTED_KEYS, version: canonical.version,
    keyId, sourceSha256: durable.sourceInventorySha256, ...(options.now === undefined ? {} : { now: options.now }) };
  let key: KeyObject;
  try {
    key = privateKey instanceof KeyObject ? privateKey : createPrivateKey(privateKey);
    if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') fail('KEY', 'Core integrity requires an Ed25519 private key.');
    const liveKey = verifyBuildAuthorization(liveBuildAuthorization, target);
    const runtimeKey = verifyRuntimeAuthorization(durable.authorization, { ...target, mode: 'live' });
    if (!liveKey.equals(runtimeKey) || !liveKey.equals(createPublicKey(key))) fail('KEY', 'Delegation and runtime signing keys differ.');
    const liveAuthorization = liveBuildAuthorization as CoreBuildAuthorization;
    if (liveAuthorization.buildCertificate.issuerKeyId !== durable.authorization.runtimeCertificate.issuerKeyId
      || canonicalAuthorization(liveAuthorization.coreCertificates) !== canonicalAuthorization(durable.authorization.coreCertificates)) {
      fail('AUTHORIZATION', 'Live and durable permissions were not issued by the same certified device.');
    }
  } catch (error) {
    if (error instanceof CoreIntegrityError) throw error;
    return fail('AUTHORIZATION', 'The live CI delegation is invalid, expired or targets another source.');
  }
  return { payload: canonical, keyId, signature: sign(null, coreDelegatedIntegritySignatureBytes(canonical, durable), key).toString('base64'), delegation: durable };
}

function sameStat(before: Stats, after: Stats): boolean {
  return before.dev === after.dev && before.ino === after.ino && before.size === after.size
    && before.mode === after.mode && before.nlink === after.nlink
    && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

function regularStat(value: Stats, displayPath: string): void {
  if (!value.isFile() || value.nlink !== 1) fail('FILE', `A protected file is special or hardlinked: ${displayPath}.`);
  if (!Number.isSafeInteger(value.size) || value.size < 0 || value.size > MAX_FILE_BYTES) {
    fail('LIMIT', `Protected file exceeds the byte limit: ${displayPath}.`);
  }
}

function readRegularFile(fullPath: string, displayPath: string, byteLimit: number): Buffer {
  const initial = lstatSync(fullPath);
  regularStat(initial, displayPath);
  if (initial.size > byteLimit) fail('LIMIT', `Metadata file exceeds its byte limit: ${displayPath}.`);
  const fd = openSync(fullPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = fstatSync(fd);
    regularStat(before, displayPath);
    if (!sameStat(initial, before)) fail('FILE', `Protected file changed while opening: ${displayPath}.`);
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(fd, bytes, offset, Math.min(HASH_CHUNK_BYTES, bytes.length - offset), offset);
      if (read === 0) fail('FILE', `Protected file was truncated: ${displayPath}.`);
      offset += read;
    }
    if (!sameStat(before, fstatSync(fd)) || !sameStat(before, lstatSync(fullPath))) {
      fail('FILE', `Protected file changed while reading: ${displayPath}.`);
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function hashRegularFile(fullPath: string, relativePath: string, initial: Stats): CoreIntegrityFileEntry {
  regularStat(initial, relativePath);
  const fd = openSync(fullPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const before = fstatSync(fd);
    regularStat(before, relativePath);
    if (!sameStat(initial, before)) fail('FILE', `Protected file changed while opening: ${relativePath}.`);
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(HASH_CHUNK_BYTES, Math.max(before.size, 1)));
    let offset = 0;
    while (offset < before.size) {
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (read === 0) fail('FILE', `Protected file was truncated: ${relativePath}.`);
      hash.update(buffer.subarray(0, read));
      offset += read;
    }
    if (!sameStat(before, fstatSync(fd)) || !sameStat(before, lstatSync(fullPath))) {
      fail('FILE', `Protected file changed while hashing: ${relativePath}.`);
    }
    return {
      path: relativePath, type: 'file', size: before.size, sha256: hash.digest('hex'),
      executable: (before.mode & 0o111) !== 0,
    };
  } finally {
    closeSync(fd);
  }
}

function insideAbsolute(candidate: string, parent: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function validateActualLink(root: string, relativePath: string, before: Stats): CoreIntegritySymlinkEntry {
  if (!isDependencyPath(relativePath) || before.nlink !== 1) fail('PATH', `Unsupported protected link: ${relativePath}.`);
  const fullPath = path.join(root, relativePath);
  const target = readlinkSync(fullPath);
  validateLinkTarget(target);
  const logicalTarget = path.resolve(path.dirname(fullPath), target);
  const actualTarget = realpathSync(fullPath);
  const allowed = (candidate: string): boolean => ALL_ROOTS.some((tree) => insideAbsolute(candidate, path.join(root, tree)))
    || WORKSPACE_DIRECTORIES.some((workspace) => candidate === path.join(root, workspace));
  if (!allowed(logicalTarget) || !allowed(actualTarget)) fail('PATH', `Dependency link escapes the protected profile: ${relativePath}.`);
  const targetStat = statSync(fullPath);
  if (!targetStat.isFile() && !targetStat.isDirectory()) fail('FILE', `Dependency link points to a special file: ${relativePath}.`);
  if (!sameStat(before, lstatSync(fullPath)) || readlinkSync(fullPath) !== target) {
    fail('FILE', `Dependency link changed while reading: ${relativePath}.`);
  }
  return { path: relativePath, type: 'symlink', target };
}

function requireAncestors(root: string, relativePath: string, aliases: Map<string, string>): void {
  const parts = relativePath.split('/');
  for (let count = 1; count < parts.length; count += 1) {
    const parent = parts.slice(0, count).join('/');
    registerPath(parent, aliases);
    const value = lstatSync(path.join(root, parent));
    if (!value.isDirectory() || value.isSymbolicLink()) fail('PATH', `Protected parent is not a real directory: ${parent}.`);
  }
}

function collectInventory(root: string): CoreIntegrityEntry[] {
  const entries: CoreIntegrityEntry[] = [];
  const aliases = new Map<string, string>();
  let bytes = 0;
  let nodes = 0;
  const add = (entry: CoreIntegrityEntry): void => {
    if (entries.length >= MAX_ENTRIES) fail('LIMIT', 'Core inventory exceeds the entry limit.');
    if (entry.type === 'file') bytes += entry.size;
    if (bytes > MAX_TOTAL_BYTES) fail('LIMIT', 'Core inventory exceeds the total byte limit.');
    entries.push(entry);
  };
  const visit = (relativePath: string): void => {
    nodes += 1;
    if (nodes > MAX_TREE_NODES) fail('LIMIT', 'Core tree exceeds the directory and entry limit.');
    registerPath(relativePath, aliases);
    const fullPath = path.join(root, relativePath);
    const before = lstatSync(fullPath);
    if (before.isSymbolicLink()) {
      add(validateActualLink(root, relativePath, before));
    } else if (before.isDirectory()) {
      for (const child of readdirSync(fullPath).sort()) visit(`${relativePath}/${child}`);
      if (!sameStat(before, lstatSync(fullPath))) fail('FILE', `Protected directory changed while scanning: ${relativePath}.`);
    } else if (before.isFile()) {
      add(hashRegularFile(fullPath, relativePath, before));
    } else {
      fail('FILE', `Special files are forbidden in protected trees: ${relativePath}.`);
    }
  };
  for (const tree of CORE_INTEGRITY_ROOTS) {
    requireAncestors(root, tree, aliases);
    const value = lstatSync(path.join(root, tree));
    if (!value.isDirectory() || value.isSymbolicLink()) fail('PATH', `Required Core tree is not a real directory: ${tree}.`);
    visit(tree);
  }
  for (const tree of CORE_INTEGRITY_OPTIONAL_ROOTS) {
    // This exact deployment subtree may have no deploy/ ancestors in a
    // non-container distribution. Existing dependency-root checks stay strict.
    if (tree === 'deploy/core-x/update') {
      try { lstatSync(path.join(root, tree)); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
    }
    requireAncestors(root, tree, aliases);
    let value: Stats;
    try { value = lstatSync(path.join(root, tree)); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (!value.isDirectory() || value.isSymbolicLink()) fail('PATH', `Optional dependency tree is not a real directory: ${tree}.`);
    visit(tree);
  }
  for (const fixed of CORE_INTEGRITY_FIXED_FILES) {
    requireAncestors(root, fixed, aliases);
    registerPath(fixed, aliases);
    add(hashRegularFile(path.join(root, fixed), fixed, lstatSync(path.join(root, fixed))));
  }
  entries.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  return entries;
}

function releaseVersion(root: string, entries: readonly CoreIntegrityEntry[]): string {
  const bytes = readRegularFile(path.join(root, 'package.json'), 'package.json', MAX_PACKAGE_BYTES);
  const entry = entries.find((candidate) => candidate.path === 'package.json');
  if (entry?.type !== 'file' || entry.size !== bytes.length || entry.sha256 !== createHash('sha256').update(bytes).digest('hex')) {
    fail('FILE', 'Root package metadata changed while scanning.');
  }
  const metadata = parseStrictJson(bytes, 'Root package metadata');
  if (!isRecord(metadata) || metadata.name !== '@bonni/core-x' || !validVersion(metadata.version)) {
    fail('VERSION', 'Root package must identify a versioned @bonni/core-x release.');
  }
  return metadata.version;
}

function canonicalRoot(root: string): string {
  if (typeof root !== 'string' || root.length === 0) fail('PATH', 'Core root is required.');
  const resolved = realpathSync(path.resolve(root));
  if (!lstatSync(resolved).isDirectory()) fail('PATH', 'Core root must be a directory.');
  return resolved;
}

function withFilesystemErrors<T>(operation: () => T): T {
  try { return operation(); } catch (error) {
    if (error instanceof CoreIntegrityError) throw error;
    const code = (error as NodeJS.ErrnoException)?.code;
    return fail('FILE', `Protected filesystem could not be read${typeof code === 'string' ? ` (${code})` : ''}.`);
  }
}

/** Works at the identical src/dist depth and deliberately ignores process ENV. */
export function ownCoreRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
}

/** Run only after final dependency installation, compilation and frontend staging. */
export function buildCoreIntegrityPayload(root: string): CoreIntegrityPayload {
  return withFilesystemErrors(() => {
    const resolved = canonicalRoot(root);
    const files = collectInventory(resolved);
    return canonicalPayload({
      schema: CORE_INTEGRITY_SCHEMA, product: 'bonni-core', line: 'x', version: releaseVersion(resolved, files),
      platform: process.platform, arch: process.arch, nodeMajor: Number(process.versions.node.split('.')[0]), files,
    });
  });
}

/** Pure signing utility; startup never creates identities, signs or enrolls trust. */
export function signCoreIntegrity(payload: CoreIntegrityPayload, keyId: string, privateKey: KeyLike): SignedCoreIntegrity {
  validateKeyId(keyId);
  const canonical = canonicalPayload(payload);
  let key: KeyObject;
  try {
    key = privateKey instanceof KeyObject ? privateKey : createPrivateKey(privateKey);
  } catch { return fail('KEY', 'The signing key could not be loaded.'); }
  if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') fail('KEY', 'Core integrity requires an Ed25519 private key.');
  return { payload: canonical, keyId, signature: sign(null, coreIntegritySignatureBytes(canonical), key).toString('base64') };
}

function validateKeyId(keyId: unknown): asserts keyId is string {
  if (typeof keyId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(keyId)) fail('KEY', 'Invalid signing key identifier.');
}

function publicVerificationKey(key: string | Buffer | KeyObject): KeyObject {
  let parsed: KeyObject;
  if (!(key instanceof KeyObject)) {
    const pem = Buffer.isBuffer(key) ? key.toString('utf8') : key;
    if (pem.length > 16_384 || !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\r?\n?$/u.test(pem)) {
      fail('KEY', 'Publisher trust must contain only an SPKI public key.');
    }
  }
  try { parsed = key instanceof KeyObject ? key : createPublicKey(key); } catch { return fail('KEY', 'Publisher public key is invalid.'); }
  if (parsed.type !== 'public' || parsed.asymmetricKeyType !== 'ed25519') fail('KEY', 'Core integrity requires an Ed25519 public key.');
  return parsed;
}

export function verifyCoreIntegritySync(root: string, options: CoreIntegrityVerifyOptions = {}): CoreIntegrityVerification {
  return withFilesystemErrors(() => {
    const resolved = canonicalRoot(root);
    const manifestPath = path.join(resolved, CORE_INTEGRITY_FILE);
    let raw: Buffer;
    try { raw = readRegularFile(manifestPath, CORE_INTEGRITY_FILE, MAX_MANIFEST_BYTES); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') fail('MANIFEST_MISSING', 'A signed Core integrity manifest is required before startup.');
      throw error;
    }
    const manifest = parseStrictJson(raw, 'Core integrity manifest');
    if (!isRecord(manifest)) fail('MANIFEST_INVALID', 'Signed manifest must be an object.');
    exactKeys(manifest, ['payload', 'keyId', 'signature'], ['delegation']);
    const payload = canonicalPayload(manifest.payload);
    validateKeyId(manifest.keyId);
    const trustedKeys = options.trustedKeys ?? CORE_INTEGRITY_TRUSTED_KEYS;
    const delegation = Object.hasOwn(manifest, 'delegation') ? canonicalDelegation(manifest.delegation) : undefined;
    let key: KeyObject;
    if (delegation) {
      try {
        key = verifyRuntimeAuthorization(delegation.authorization, { trustedKeys, version: payload.version,
          keyId: manifest.keyId, sourceSha256: delegation.sourceInventorySha256, mode: 'durable' });
      } catch { return fail('AUTHORIZATION', 'The durable runtime delegation is not authorized by the installed publisher trust.'); }
    } else {
      const trustedKey = trustedKeys[manifest.keyId];
      if (!Object.hasOwn(trustedKeys, manifest.keyId) || trustedKey === undefined) fail('KEY', 'The manifest signer is not an allowed publisher.');
      key = publicVerificationKey(trustedKey);
    }
    if (typeof manifest.signature !== 'string' || manifest.signature.length !== 88) fail('SIGNATURE', 'Invalid manifest signature.');
    const signature = Buffer.from(manifest.signature, 'base64');
    if (signature.length !== 64 || signature.toString('base64') !== manifest.signature
      || !verify(null, delegation ? coreDelegatedIntegritySignatureBytes(payload, delegation) : coreIntegritySignatureBytes(payload), key, signature)) {
      fail('SIGNATURE', 'Core integrity signature verification failed.');
    }
    if (payload.platform !== process.platform || payload.arch !== process.arch
      || payload.nodeMajor !== Number(process.versions.node.split('.')[0])) {
      fail('PROFILE', 'The manifest targets another operating system, architecture or Node major version.');
    }
    if (options.expectedVersion !== undefined && payload.version !== options.expectedVersion) {
      fail('VERSION', 'The signed Core version differs from the required version.');
    }
    const actual = collectInventory(resolved);
    const version = releaseVersion(resolved, actual);
    if (payload.version !== version) fail('VERSION', 'The signed Core version differs from package.json.');
    if (actual.length !== payload.files.length) fail('MISMATCH', 'Protected Core entries are missing or additional entries exist.');
    for (let index = 0; index < actual.length; index += 1) {
      const expected = payload.files[index];
      const current = actual[index];
      if (!expected || !current) fail('MISMATCH', 'Protected Core entry count differs.');
      if (current.path !== expected.path || current.type !== expected.type) fail('MISMATCH', `Protected path or type differs: ${expected.path}.`);
      if (expected.type === 'file' && current.type === 'file') {
        if (expected.size !== current.size || expected.sha256 !== current.sha256
          || (expected.executable !== undefined && expected.executable !== current.executable)) {
          fail('MISMATCH', `Protected Core file differs: ${expected.path}.`);
        }
      } else if (expected.type === 'symlink' && current.type === 'symlink' && expected.target !== current.target) {
        fail('MISMATCH', `Protected dependency link differs: ${expected.path}.`);
      }
    }
    return {
      root: resolved, version, keyId: manifest.keyId, files: actual.length,
      bytes: actual.reduce((total, entry) => total + (entry.type === 'file' ? entry.size : 0), 0),
    };
  });
}
