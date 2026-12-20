import { randomUUID } from 'node:crypto';
import { createModulePrivateDataRuntime } from '../../../../platform/security/crypto/module-private-data-runtime.js';
import { transferCapabilities, type TransferConfig, type TransferTransport } from './transfer-contracts.js';
import { normalizeTransferConfig, normalizeTransferPath } from './transfer-common.js';
import { transferClientTransport } from './transfer-client.js';
import { createTransferRepository, TransferConnectionError, transferConnectionId, transferOwnerId, transferRevision, type TransferRepository, type StoredTransferConnection } from './transfer-repository.js';

export const TRANSFER_INPUT_FIELDS = ['name', 'server', 'protocol', 'mode', 'port', 'ftpsMode', 'folder', 'readOnly', 'allowInsecure', 'hostFingerprint', 'username', 'password'] as const;
const FIELD = 'transfer.credentials.v1';
const MAX_UPLOAD = 25 * 1024 * 1024;
const fail = (code: string, status = 400): never => { throw new TransferConnectionError(code, status); };
export function transferConfigInput(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !(TRANSFER_INPUT_FIELDS as readonly string[]).includes(key))) fail('TRANSFER_CONFIG_INVALID');
  return value as Record<string, unknown>;
}
type PrivateData = Pick<ReturnType<typeof createModulePrivateDataRuntime>, 'encrypt' | 'decrypt'>;
export function createTransferConnectionService(options: { repository?: TransferRepository; transport?: TransferTransport; privateData?: PrivateData; now?: () => Date; newId?: () => string } = {}) {
  const repository = options.repository ?? createTransferRepository();
  const transport = options.transport ?? transferClientTransport;
  const privateData = options.privateData ?? createModulePrivateDataRuntime('core.transfer-connections');
  const now = () => (options.now?.() ?? new Date()).toISOString();
  const requiredPath = (value: unknown) => normalizeTransferPath(value, { allowEmpty: false });
  // The existing port lowercases its context. Hex is an encoding, preserving
  // case-sensitive account IDs while staying inside that established API.
  const subject = (owner: string, id: string) => `${Buffer.from(transferOwnerId(owner), 'utf8').toString('hex')}:${transferConnectionId(id)}`;
  const normalize = (input: Record<string, unknown>, previous?: TransferConfig) => {
    const credentials = { ...(previous?.credentials ?? {}), ...Object.fromEntries(['username', 'password'].filter(key => key in input && input[key] !== undefined).map(key => [key, input[key]])) };
    const config = { ...(previous ?? {}), ...Object.fromEntries(Object.entries(input).filter(([key]) => !['username', 'password'].includes(key))), credentials };
    const normalized = normalizeTransferConfig(config);
    if (!normalized.credentials.username || !normalized.credentials.password) fail('TRANSFER_CONFIG_INVALID');
    if (previous && input.password === undefined && (normalized.server !== previous.server || normalized.protocol !== previous.protocol
      || normalized.port !== previous.port || normalized.ftpsMode !== previous.ftpsMode || normalized.hostFingerprint !== previous.hostFingerprint
      || normalized.credentials.username !== previous.credentials.username)) fail('TRANSFER_PASSWORD_REENTRY_REQUIRED', 409);
    return normalized;
  };
  const open = (owner: string, row: StoredTransferConnection): TransferConfig => {
    try {
      const plain = privateData.decrypt(subject(owner, row.id), FIELD, row.credentialsEncrypted);
      if (!plain) fail('TRANSFER_STORAGE_UNAVAILABLE', 503);
      return normalizeTransferConfig({ ...row.config, credentials: JSON.parse(plain!) });
    } catch { return fail('TRANSFER_STORAGE_UNAVAILABLE', 503); }
  };
  const publicConnection = (row: StoredTransferConnection, config: TransferConfig) => {
    const { credentials, ...metadata } = config;
    return {
    id: row.id, ...metadata, username: credentials.username,
    capabilities: transferCapabilities(config),
    hasPassword: true, credentialsConfigured: true, revision: row.revision,
    createdAt: row.createdAt, updatedAt: row.updatedAt, checkedAt: row.checkedAt,
  }; };
  const seal = (owner: string, id: string, config: TransferConfig) => {
    const encrypted = privateData.encrypt(subject(owner, id), FIELD, JSON.stringify(config.credentials));
    if (!encrypted) fail('TRANSFER_STORAGE_UNAVAILABLE', 503);
    return encrypted!;
  };
  async function loaded(owner: string, id: string) { const row = await repository.get(owner, transferConnectionId(id)); return { row, config: open(owner, row) }; }
  async function writable(owner: string, id: string) {
    const value = await loaded(owner, id);
    if (value.config.readOnly) fail('TRANSFER_READ_ONLY', 403);
    return value;
  }
  async function absent(config: TransferConfig, target: string) {
    const split = target.lastIndexOf('/'), parent = split < 0 ? '' : target.slice(0, split), name = target.slice(split + 1);
    const entries = await transport.list(config, parent);
    if (entries.some(entry => entry.name === name)) fail('TRANSFER_TARGET_EXISTS', 409);
  }
  return {
    async list(owner: string) {
      const rows = await repository.list(owner);
      let capabilities;
      try { capabilities = await transport.health(); }
      catch { capabilities = { available: false, client: 'ftp-ftps-sftp' as const, version: null, code: 'TRANSFER_OPERATION_FAILED' }; }
      return { connections: rows.map(row => publicConnection(row, open(owner, row))), capabilities };
    },
    async test(owner: string, input: unknown) { await repository.assertOwner(owner); return transport.probe(normalize(transferConfigInput(input))); },
    async create(owner: string, input: unknown) {
      await repository.assertOwner(owner);
      if ((await repository.list(owner)).length >= 100) fail('TRANSFER_CONNECTION_LIMIT', 409);
      const config = normalize(transferConfigInput(input));
      const id = transferConnectionId(options.newId?.() ?? randomUUID());
      // Check key availability before sending any credentials to a server.
      const credentialsEncrypted = seal(owner, id, config);
      const result = await transport.probe(config);
      if (config.protocol === 'sftp' && !config.hostFingerprint) fail('TRANSFER_HOST_KEY_REQUIRED', 409);
      const timestamp = now(); const { credentials: _credentials, ...metadata } = config;
      const row: StoredTransferConnection = { schemaVersion: 1, id, ownerId: owner, config: metadata, credentialsEncrypted,
        revision: 1, createdAt: timestamp, updatedAt: timestamp, checkedAt: result.checkedAt };
      await repository.create(owner, row);
      return { connection: publicConnection(row, config) };
    },
    async update(owner: string, id: string, input: unknown, revision: number) {
      transferRevision(revision); const { row, config: previous } = await loaded(owner, id);
      if (row.revision !== revision) fail('TRANSFER_REVISION_CONFLICT', 409);
      const config = normalize(transferConfigInput(input), previous);
      const credentialsEncrypted = seal(owner, id, config);
      const result = await transport.probe(config);
      if (config.protocol === 'sftp' && !config.hostFingerprint) fail('TRANSFER_HOST_KEY_REQUIRED', 409);
      const { credentials: _credentials, ...metadata } = config;
      const next = { ...row, config: metadata, credentialsEncrypted, revision: revision + 1, updatedAt: now(), checkedAt: result.checkedAt };
      await repository.replace(owner, next, revision);
      return { connection: publicConnection(next, config) };
    },
    async testSaved(owner: string, id: string) { const { config } = await loaded(owner, id); return transport.probe(config); },
    async disconnect(owner: string, id: string, revision: number) { await repository.remove(owner, transferConnectionId(id), transferRevision(revision)); return { ok: true }; },
    async listEntries(owner: string, id: string, input: unknown) {
      const { row, config } = await loaded(owner, id), path = normalizeTransferPath(input, { allowEmpty: true });
      return { connection: publicConnection(row, config), path, entries: await transport.list(config, path), capabilities: transferCapabilities(config) };
    },
    async download(owner: string, id: string, input: unknown) {
      const { config } = await loaded(owner, id), path = requiredPath(input);
      return { bytes: await transport.download(config, path), fileName: path.split('/').at(-1)!, contentType: 'application/octet-stream' };
    },
    async upload(owner: string, id: string, input: unknown, bytes: Buffer) {
      const { config } = await writable(owner, id), path = requiredPath(input);
      if (!Buffer.isBuffer(bytes) || bytes.length > MAX_UPLOAD) fail('TRANSFER_UPLOAD_INVALID', 413);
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
      if (!['file', 'directory'].includes(kind)) fail('TRANSFER_PATH_INVALID');
      await transport.remove(config, path, kind); return { ok: true };
    },
  };
}
export type TransferConnectionService = ReturnType<typeof createTransferConnectionService>;
