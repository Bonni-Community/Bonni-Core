import pg from 'pg';
import { drainMirrorJournal } from '../apps/backend/src/core/database/mirror-journal.js';
const source = new pg.Pool({ connectionString: process.env.BONNI_MIRROR_TEST_SOURCE_URL });
const target = new pg.Pool({ connectionString: process.env.BONNI_MIRROR_TEST_TARGET_URL });
try {
  const result = await drainMirrorJournal(source, target, process.env.BONNI_MIRROR_TEST_SCHEMA!);
  process.stdout.write(JSON.stringify(result));
  if (result.error || result.pending) process.exitCode = 1;
} finally { await Promise.all([source.end(), target.end()]); }
