import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const root = process.env.BONNI_STUEBERL_REALTIME_APP_ROOT, fixture = process.env.BONNI_STUEBERL_REALTIME_FIXTURE, url = process.env.BONNI_STUEBERL_REALTIME_DATABASE_URL;
if (!root || !fixture || !url) throw Error('STUEBERL_REALTIME_RESTART_INPUT_MISSING');
const namespace = createRequire(path.join(fixture, 'client/index.js'))('./index.js');
const client = new namespace.PrismaClient({ datasources: { db: { url } } });
try {
  const { createOpenTabsDatabase } = await import(pathToFileURL(path.join(root, 'backend/src/system/realtime/open-tabs-database.ts')).href);
  const { createOpenTabsProvider } = await import(pathToFileURL(path.join(root, 'backend/src/system/realtime/open-tabs-provider.ts')).href);
  const database = createOpenTabsDatabase(client); await database.initialize();
  const provider = createOpenTabsProvider(database.database, { load: async () => ({}), memberIds: async () => [], generationReady: async () => false });
  process.stdout.write(JSON.stringify(await provider.cursor()) + '\n');
} finally { await client.$disconnect(); }
