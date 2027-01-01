import { createHash } from 'node:crypto';
import { constants, openSync, closeSync, fstatSync, readFileSync, lstatSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { realtimeCursorSchema, realtimeRevisionSchema, BAR_OPEN_TABS_SCOPE, type BarRealtimeCursor } from '@bonni/core-contracts';
import { inspectRestoreBootStateSync } from '../../../scripts/backup/restore-launch-gate.mjs';
import { appRealtimeAdmissionFiles, readRealtimeRecord, readRealtimeBytes, writeRealtimeRecord } from './admission-state.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const oid = z.string().regex(/^[1-9][0-9]{0,19}$/);
const highWaterSchema = z.object({ schema: z.literal('bonni.app-realtime-high-water/v1'), entries: z.array(z.object({
  operationId: z.uuid(), streamId: z.uuid(), revision: realtimeRevisionSchema, databaseOid: oid, endpointSha256: hash,
  target: z.enum(['normal', 'redundant', 'local']),
}).strict()).max(16) }).strict();
const admissionSchema = z.object({ schema: z.literal('bonni.app-realtime-admission/v1'), operation: z.enum(['restore', 'initial']),
  operationId: z.uuid(), planHash: hash, profileSha256: hash, programSha256: hash, allowedProgramSha256: z.array(hash).min(1).max(16),
  routingHashes: z.array(z.object({ path: z.string().max(4096).refine(path.isAbsolute), sha256: hash.nullable() }).strict()).max(16),
  scopes: z.array(z.object({ moduleKey: z.literal('app.stueberlapp'), scope: z.literal(BAR_OPEN_TABS_SCOPE), streamId: z.uuid(),
    revision: realtimeRevisionSchema, clusterId: oid, databaseOid: oid, databaseName: z.string().min(1).max(63),
    canonicalKey: z.string().min(1).max(63), target: z.enum(['normal', 'redundant', 'local']), endpointSha256: hash }).strict()).min(1).max(16),
}).strict();
export type RealtimeDatabaseIdentity = { databaseName: string; databaseOid: string; target: 'normal' | 'redundant' | 'local'; endpointSha256: string; routingRevision: number; role: string };
export type GenerationAdmissionOptions = { files: string[]; backendRoot: string; programRoot: string; stateRoot: string;
  environment: NodeJS.ProcessEnv; readIdentity(): Promise<RealtimeDatabaseIdentity> };
function programHash(root: string) {
  const file = path.join(root, 'CORE-INTEGRITY.json'), fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = fstatSync(fd), named = lstatSync(file);
    if (!before.isFile() || before.nlink !== 1 || before.size > 32 * 1024 * 1024 || before.ino !== named.ino || before.dev !== named.dev) throw Error('REALTIME_PROGRAM_BINDING_INVALID');
    const bytes = readFileSync(fd), after = fstatSync(fd);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw Error('REALTIME_PROGRAM_BINDING_CHANGED');
    return createHash('sha256').update(bytes).digest('hex');
  } finally { closeSync(fd); }
}
function routingMatches(entries: z.infer<typeof admissionSchema>['routingHashes'], stateRoot: string) {
  const names = entries.map(entry => path.basename(entry.path));
  if (new Set(names).size !== names.length || names.some(name => !['database-routing.json', 'data-domain-routing.json'].includes(name))) return false;
  return entries.every(entry => {
    // The host helper and application container mount the same state at
    // different absolute paths. Only these two fixed logical files are mapped.
    const bytes = readRealtimeBytes(path.join(stateRoot, 'system', path.basename(entry.path)));
    return bytes === null ? entry.sha256 === null : createHash('sha256').update(bytes).digest('hex') === entry.sha256;
  });
}
/** A missing receipt never becomes authority on process startup. Calls are
 * serialized so parallel old reads cannot move the durable high-water back. */
export function createBarGenerationAdmission(options: GenerationAdmissionOptions) {
  let queue: Promise<unknown> = Promise.resolve();
  async function check(readCursor: () => Promise<BarRealtimeCursor>) {
    try {
      if ((options.environment.SYSTEM_SLOT_ROLE || 'active') !== 'active'
        || /^(true|1)$/i.test(options.environment.SYSTEM_UPDATE_PROBE_MODE || '')) return false;
      const boot = inspectRestoreBootStateSync({ backendRoot: options.backendRoot, environment: options.environment, currentDirectory: options.backendRoot });
      if (boot.handoffRequired) return false;
      const records = options.files.map(file => readRealtimeRecord(file)).filter(value => value !== null);
      if (!records.length || records.some(value => !isDeepStrictEqual(value, records[0]))) return false;
      const proof = admissionSchema.parse(records[0]);
      if (!proof.allowedProgramSha256.includes(programHash(options.programRoot)) || !routingMatches(proof.routingHashes, options.stateRoot)) return false;
      const revocation = readRealtimeRecord(path.join(options.stateRoot, 'system', 'app-realtime-revoked.json'));
      if (revocation && (revocation.schema !== 'bonni.app-realtime-revocation/v1' || !Array.isArray(revocation.operationIds)
        || revocation.operationIds.includes(proof.operationId))) return false;
      const identity = await options.readIdentity();
      const cursor = realtimeCursorSchema.parse(await readCursor());
      const after = await options.readIdentity();
      if (!isDeepStrictEqual(identity, after)) return false;
      const matching = proof.scopes.filter(scope => scope.streamId === cursor.streamId && scope.target === identity.target
        && scope.databaseName === identity.databaseName && scope.databaseOid === identity.databaseOid && scope.endpointSha256 === identity.endpointSha256);
      if (matching.length !== 1 || BigInt(cursor.revision) < BigInt(matching[0]!.revision)) return false;
      const highFile = path.join(options.stateRoot, 'system', 'app-realtime-high-water.json');
      const prior = readRealtimeRecord(highFile);
      const high = prior ? highWaterSchema.parse(prior) : { schema: 'bonni.app-realtime-high-water/v1' as const, entries: [] };
      const entries = high.entries.filter(item => item.operationId === proof.operationId);
      const same = (item: typeof entries[number]) => item.streamId === cursor.streamId && item.databaseOid === identity.databaseOid
        && item.endpointSha256 === identity.endpointSha256 && item.target === identity.target;
      const observed = entries.filter(same);
      if (observed.length > 1 || observed[0] && BigInt(cursor.revision) < BigInt(observed[0].revision)) return false;
      const final = options.files.map(file => readRealtimeRecord(file)).filter(value => value !== null);
      if (!isDeepStrictEqual(records, final) || !routingMatches(proof.routingHashes, options.stateRoot)
        || !isDeepStrictEqual(revocation, readRealtimeRecord(path.join(options.stateRoot, 'system', 'app-realtime-revoked.json')))
        || inspectRestoreBootStateSync({ backendRoot: options.backendRoot, environment: options.environment, currentDirectory: options.backendRoot }).handoffRequired) return false;
      if (!observed[0] || observed[0].revision !== cursor.revision) {
        const next = { schema: high.schema, entries: [...entries.filter(item => !same(item)), { operationId: proof.operationId,
          streamId: cursor.streamId, revision: cursor.revision, databaseOid: identity.databaseOid,
          endpointSha256: identity.endpointSha256, target: identity.target }] };
        writeRealtimeRecord(highFile, highWaterSchema.parse(next));
      }
      return true;
    } catch { return false; }
  }
  return (readCursor: () => Promise<BarRealtimeCursor>) => {
    const result = queue.then(() => check(readCursor)); queue = result.catch(() => undefined); return result;
  };
}
let live: ReturnType<typeof createBarGenerationAdmission> | undefined;
export async function barGenerationAdmitted(readCursor: () => Promise<BarRealtimeCursor>) {
  if (!live) {
    const [{ env }, { getDataDomainRuntimeIdentity }] = await Promise.all([import('../config/env.js'), import('../database/prisma.js')]);
    const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    live = createBarGenerationAdmission({ files: appRealtimeAdmissionFiles(env.BONNI_PRODUCT_ROOT, env.BONNI_RUN_INSTALL_ROOT), backendRoot,
      programRoot: env.BONNI_PROGRAM_ROOT, stateRoot: env.BONNI_RUNTIME_STATE_ROOT, environment: process.env,
      readIdentity: () => getDataDomainRuntimeIdentity('stueberl') });
  }
  return live(readCursor);
}
