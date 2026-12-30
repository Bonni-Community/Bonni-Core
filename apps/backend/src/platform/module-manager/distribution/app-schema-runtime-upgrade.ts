import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { normalizePrismaConnectionString } from '../../../core/database/prisma.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
async function contracts() { return import(pathToFileURL(path.join(backendRoot, 'scripts/apps/app-schema-contract.mjs')).href); }
export type DeclaredAppUpgrade = { id: string; sha256: string; plan: Record<string, any>; contract: Record<string, any> };

/** Read the declared, hash-bound plan before importing the generated client or
 * opening a connection. The caller supplies only the verified private image. */
export async function readDeclaredAppUpgrade(appRoot: string, moduleKey: string, database: any): Promise<DeclaredAppUpgrade | null> {
  return (await contracts()).readAppSchemaUpgrade(appRoot, moduleKey, database);
}

export async function applyDeclaredAppUpgrade(input: {
  migration: DeclaredAppUpgrade; moduleKey: string; domain: string;
  runtimeUrls: readonly string[]; maintenanceUrl: string;
}) {
  const { migration, moduleKey, domain } = input;
  if (migration.plan.moduleKey !== moduleKey || migration.plan.domain !== domain) throw new Error('APP_SCHEMA_DOMAIN_DENIED');
  const contract = await contracts();
  const { upgradeAppSchema } = await import(pathToFileURL(path.join(backendRoot, 'scripts/apps/app-schema-upgrade.mjs')).href);
  // Resolve every address before the first write. Keep the existing explicit
  // maintenance-connection policy; do not broaden credentials or DB targets.
  const addresses = [...new Set(input.runtimeUrls.map(url => contract.appSchemaUpgradeConnection(url, input.maintenanceUrl, domain)))].reverse();
  if (!addresses.length) throw new Error('APP_SCHEMA_DATABASE_ROUTING_REQUIRED');
  const results: Array<{ applied: boolean }> = [];
  for (const url of addresses) {
    const client = new pg.Client({ connectionString: normalizePrismaConnectionString(url), connectionTimeoutMillis: 15000 });
    let phase = 'database-connect';
    try {
      await client.connect(); phase = 'schema-upgrade';
      results.push(await upgradeAppSchema(client, migration));
    } catch (error) {
      if (error instanceof Error) Object.assign(error, { diagnostic: {
        databaseDomain: domain, connectionPhase: phase, migrationId: migration.id,
      } });
      throw error;
    } finally { await client.end(); }
  }
  return results;
}
