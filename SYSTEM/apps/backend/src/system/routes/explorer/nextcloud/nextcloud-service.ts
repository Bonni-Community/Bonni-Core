import { randomUUID } from 'node:crypto';
import { createModulePrivateDataRuntime } from '../../../../platform/security/crypto/module-private-data-runtime.js';
import type { NextcloudConfig, NextcloudTransport } from './nextcloud-contracts.js';
import { normalizeNextcloudConfig, normalizeNextcloudPath, nextcloudClientTransport } from './nextcloud-client.js';
import { createNextcloudRepository, NextcloudConnectionError, nextcloudConnectionId, nextcloudOwnerId, nextcloudRevision, type NextcloudRepository, type StoredNextcloudConnection } from './nextcloud-repository.js';

export const NEXTCLOUD_INPUT_FIELDS = ['name', 'server', 'username', 'password', 'mode', 'webdavUrl', 'folder', 'readOnly'] as const;
const FIELD = 'nextcloud.credentials.v1';
const MAX_UPLOAD = 25 * 1024 * 1024;
const fail = (code: string, status = 400): never => { throw new NextcloudConnectionError(code, status); };
export function nextcloudConfigInput(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !(NEXTCLOUD_INPUT_FIELDS as readonly string[]).includes(key))) fail('NEXTCLOUD_CONFIG_INVALID');
  return value as Record<string, unknown>;
}
type PrivateData = Pick<ReturnType<typeof createModulePrivateDataRuntime>, 'encrypt' | 'decrypt'>;
export function createNextcloudConnectionService(options: { repository?: NextcloudRepository; transport?: NextcloudTransport; privateData?: PrivateData; now?: () => Date; newId?: () => string } = {}) {
  const repository = options.repository ?? createNextcloudRepository();
  const transport = options.transport ?? nextcloudClientTransport;
  const privateData = options.privateData ?? createModulePrivateDataRuntime('core.nextcloud-connections');
  const now = () => (options.now?.() ?? new Date()).toISOString();
  const requiredPath = (value: unknown) => normalizeNextcloudPath(value, { allowEmpty: false });
  // The existing port lowercases its context. Hex is an encoding, preserving
  // case-sensitive account IDs while staying inside that established API.
  const subject = (owner: string, id: string) => `${Buffer.from(nextcloudOwnerId(owner), 'utf8').toString('hex')}:${nextcloudConnectionId(id)}`;
  const normalize = (input: Record<string, unknown>, previous?: NextcloudConfig) => {
    const changedUrl = (value: unknown, current: string) => {
      if (typeof value !== 'string' || !value) return false;
      try { return new URL(value.trim()).href.replace(/\/+$/, '') !== new URL(current).href.replace(/\/+$/, ''); }
      catch { return false; } // The full normalizer reports malformed values below.
    };
    if (previous && input.password === undefined && (changedUrl(input.server, previous.server) || changedUrl(input.webdavUrl, previous.webdavUrl)
      || typeof input.username === 'string' && input.username !== previous.credentials.username)) fail('NEXTCLOUD_PASSWORD_REENTRY_REQUIRED', 409);
    const credentials = { ...(previous?.credentials ?? {}), ...Object.fromEntries(['username', 'password'].filter(key => key in input).map(key => [key, input[key]])) };
    const config = { ...(previous ?? {}), ...Object.fromEntries(Object.entries(input).filter(([key]) => !['username', 'password'].includes(key))), credentials };
    const normalized = normalizeNextcloudConfig(config);
    if (!normalized.credentials.username || !normalized.credentials.password) fail('NEXTCLOUD_CONFIG_INVALID');
    if (previous && input.password === undefined && (normalized.server !== previous.server || normalized.webdavUrl !== previous.webdavUrl
      || normalized.credentials.username !== previous.credentials.username)) fail('NEXTCLOUD_PASSWORD_REENTRY_REQUIRED', 409);
    return normalized;
  };
  const open = (owner: string, row: StoredNextcloudConnection): NextcloudConfig => {
    try {
      const plain = privateData.decrypt(subject(owner, row.id), FIELD, row.credentialsEncrypted);
      if (!plain) fail('NEXTCLOUD_STORAGE_UNAVAILABLE', 503);
      return normalizeNextcloudConfig({ ...row.config, credentials: JSON.parse(plain!) });
    } catch { return fail('NEXTCLOUD_STORAGE_UNAVAILABLE', 503); }
  };
  const publicConnection = (row: StoredNextcloudConnection, config: NextcloudConfig) => {
    const { credentials, ...metadata } = config;
    return {
    id: row.id, ...metadata, username: credentials.username,
    hasPassword: true, credentialsConfigured: true, revision: row.revision,
    createdAt: row.createdAt, updatedAt: row.updatedAt, checkedAt: row.checkedAt,
  }; };
  const seal = (owner: string, id: string, config: NextcloudConfig) => {
    const encrypted = privateData.encrypt(subject(owner, id), FIELD, JSON.stringify(config.credentials));
    if (!encrypted) fail('NEXTCLOUD_STORAGE_UNAVAILABLE', 503);
    return encrypted!;
  };
  async function loaded(owner: string, id: string) { const row = await repository.get(owner, nextcloudConnectionId(id)); return { row, config: open(owner, row) }; }
  async function writable(owner: string, id: string) {
    const value = await loaded(owner, id);
    if (value.config.readOnly) fail('NEXTCLOUD_READ_ONLY', 403);
    return value;
  }
  async function absent(config: NextcloudConfig, target: string) {
    const split = target.lastIndexOf('/'), parent = split < 0 ? '' : target.slice(0, split), name = target.slice(split + 1);
    const entries = await transport.list(config, parent);
    if (entries.some(entry => entry.name === name)) fail('NEXTCLOUD_TARGET_EXISTS', 409);
  }
  return {
    async list(owner: string) {
      const rows = await repository.list(owner);
      let capabilities;
      try { capabilities = await transport.health(); }
      catch { capabilities = { available: false, client: 'nextcloud-webdav' as const, version: null, code: 'NEXTCLOUD_OPERATION_FAILED' }; }
      return { connections: rows.map(row => publicConnection(row, open(owner, row))), capabilities: { ...capabilities, folderDelete: false } };
    },
    async test(owner: string, input: unknown) { await repository.assertOwner(owner); return transport.probe(normalize(nextcloudConfigInput(input))); },
    async create(owner: string, input: unknown) {
      await repository.assertOwner(owner);
      if ((await repository.list(owner)).length >= 100) fail('NEXTCLOUD_CONNECTION_LIMIT', 409);
      const config = normalize(nextcloudConfigInput(input));
      const id = nextcloudConnectionId(options.newId?.() ?? randomUUID());
      // Check key availability before sending any credentials to a server.
      const credentialsEncrypted = seal(owner, id, config);
      const result = await transport.probe(config);
      const timestamp = now(); const { credentials: _credentials, ...metadata } = config;
      const row: StoredNextcloudConnection = { schemaVersion: 1, id, ownerId: owner, config: metadata, credentialsEncrypted,
        revision: 1, createdAt: timestamp, updatedAt: timestamp, checkedAt: result.checkedAt };
      await repository.create(owner, row);
      return { connection: publicConnection(row, config) };
    },
    async update(owner: string, id: string, input: unknown, revision: number) {
      nextcloudRevision(revision); const { row, config: previous } = await loaded(owner, id);
      if (row.revision !== revision) fail('NEXTCLOUD_REVISION_CONFLICT', 409);
      const config = normalize(nextcloudConfigInput(input), previous);
      const credentialsEncrypted = seal(owner, id, config);
      const result = await transport.probe(config);
      const { credentials: _credentials, ...metadata } = config;
      const next = { ...row, config: metadata, credentialsEncrypted, revision: revision + 1, updatedAt: now(), checkedAt: result.checkedAt };
      await repository.replace(owner, next, revision);
      return { connection: publicConnection(next, config) };
    },
    async testSaved(owner: string, id: string) { const { config } = await loaded(owner, id); return transport.probe(config); },
    async disconnect(owner: string, id: string, revision: number) { await repository.remove(owner, nextcloudConnectionId(id), nextcloudRevision(revision)); return { ok: true }; },
    async listEntries(owner: string, id: string, input: unknown) {
      const { row, config } = await loaded(owner, id), path = normalizeNextcloudPath(input, { allowEmpty: true });
      return { connection: publicConnection(row, config), path, entries: await transport.list(config, path), capabilities: { folderDelete: false } };
    },
    async download(owner: string, id: string, input: unknown) {
      const { config } = await loaded(owner, id), path = requiredPath(input);
      return { bytes: await transport.download(config, path), fileName: path.split('/').at(-1)!, contentType: 'application/octet-stream' };
    },
    async upload(owner: string, id: string, input: unknown, bytes: Buffer) {
      const { config } = await writable(owner, id), path = requiredPath(input);
      if (!Buffer.isBuffer(bytes) || bytes.length > MAX_UPLOAD) fail('NEXTCLOUD_UPLOAD_INVALID', 413);
      await absent(config, path); await transport.upload(config, path, bytes); return { ok: true };
    },
    async mkdir(owner: string, id: string, input: unknown) {
      const { config } = await writable(owner, id), path = requiredPath(input);
      await absent(config, path); await transport.mkdir(config, path); return { ok: true };
    },
    async rename(owner: string, id: string, from: unknown, to: unknown) {
      const { config } = await writable(owner, id), source = requiredPath(from), target = requiredPath(to);
      await absent(config, target); await transport.rename(config, source, target); return { ok: true };
    },
    async remove(owner: string, id: string, input: unknown, kind: 'file' | 'directory') {
      const { config } = await writable(owner, id), path = requiredPath(input);
      if (!['file', 'directory'].includes(kind)) fail('NEXTCLOUD_PATH_INVALID');
      if (kind === 'directory') fail('NEXTCLOUD_DIRECTORY_DELETE_UNSUPPORTED', 405);
      await transport.remove(config, path, kind); return { ok: true };
    },
  };
}
export type NextcloudConnectionService = ReturnType<typeof createNextcloudConnectionService>;
