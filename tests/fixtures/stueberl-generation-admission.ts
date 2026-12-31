import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BarRealtimeCursor } from '@bonni/core-contracts';
import { createBarGenerationAdmission, type GenerationAdmissionOptions } from '../../apps/backend/dist/core/realtime/generation-admission.js';
import { writeRealtimeRecord } from '../../apps/backend/dist/core/realtime/admission-state.js';

/** Test-only external host records. The production validator and actual App DB
 * identity are used; these synthetic program/profile bytes confer no production
 * authority and never leave the disposable fixture directory. */
export async function stueberlAdmissionFixture(input: {
  appUrl: string;
  databaseIdentity: { name: string; oid: string; clusterId: string };
}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'bonni-stueberl-admission-'));
  const programRoot = path.join(directory, 'program'), backendRoot = path.join(directory, 'backend'), stateRoot = path.join(directory, 'state');
  const file = path.join(directory, 'admission', 'receipt.json');
  await Promise.all([programRoot, backendRoot, stateRoot, path.dirname(file)].map(value => mkdir(value, { mode: 0o700 })));
  const program = JSON.stringify({ fixture: 'synthetic-program-identity; not production authority' });
  await writeFile(path.join(programRoot, 'CORE-INTEGRITY.json'), program, { mode: 0o600 });
  const programHash = createHash('sha256').update(program).digest('hex'), url = new URL(input.appUrl);
  const endpointSha256 = createHash('sha256').update(JSON.stringify({ host: url.hostname.toLowerCase(), port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)), role: decodeURIComponent(url.username) })).digest('hex');
  const options: GenerationAdmissionOptions = { files: [file], backendRoot, programRoot, stateRoot, environment: { SYSTEM_SLOT_ROLE: 'active' },
    readIdentity: async () => ({ databaseName: input.databaseIdentity.name, databaseOid: input.databaseIdentity.oid, target: 'normal',
      endpointSha256, routingRevision: 1, role: 'normal' }) };
  return {
    check: createBarGenerationAdmission(options),
    restart: () => createBarGenerationAdmission(options),
    allow(cursor: BarRealtimeCursor) {
      writeRealtimeRecord(file, { schema: 'bonni.app-realtime-admission/v1', operation: 'initial', operationId: randomUUID(),
        planHash: 'a'.repeat(64), profileSha256: 'b'.repeat(64), programSha256: programHash, allowedProgramSha256: [programHash], routingHashes: [],
        scopes: [{ moduleKey: 'app.stueberlapp', ...cursor, clusterId: input.databaseIdentity.clusterId, databaseOid: input.databaseIdentity.oid,
          databaseName: input.databaseIdentity.name, canonicalKey: 'normal-stueberl', target: 'normal', endpointSha256 }] });
    },
    deny: () => rm(file),
    close: () => rm(directory, { recursive: true, force: true }),
  };
}
