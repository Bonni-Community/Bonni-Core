import pg from 'pg';
import { installMirrorJournal } from '../../src/core/database/mirror-journal.js';
import { initializeDatabaseRouting, getDatabaseTargetConnectionString } from '../../src/core/database/database-routing.js';
import { getDataDomainConnectionString, getDataDomainRoutingStatus } from '../../src/core/database/data-domain-routing.js';
import { dataDomains, dataDomainOwnerRoles, dataDomainRuntimeRoles } from '../../src/core/database/data-domains.js';

/** Add technical schemas and triggers to existing databases. No business DDL,
 * schema push, reset, dump restore, TRUNCATE or business-row writes occur here.
 */
await initializeDatabaseRouting();
const configured = getDataDomainRoutingStatus().configured;
let prepared = 0;
domains: for (const domain of dataDomains) for (const target of ['normal', 'redundant'] as const) {
  if (!configured[domain]?.[target]) continue;
  const runtime = new URL(getDataDomainConnectionString(domain, target, getDatabaseTargetConnectionString(target)));
  const credential = new URL((target === 'redundant' ? process.env.REDUNDANT_DATABASE_MAINTENANCE_URL : undefined)
    || process.env.DATABASE_MAINTENANCE_URL || process.env.DATABASE_URL!);
  runtime.username = credential.username; runtime.password = credential.password;
  const client = new pg.Client({ connectionString: runtime.href, connectionTimeoutMillis: 5_000 });
  try {
    await client.connect();
    await installMirrorJournal(client, domain, dataDomainOwnerRoles[domain], dataDomainRuntimeRoles[domain]);
    prepared++;
    console.info(`Mirror journal prepared: ${domain}/${target}; business data retained.`);
  } catch (error) {
    console.error(`Mirror preparation failed: ${domain}/${target}`, { code: (error as { code?: string }).code || 'MIRROR_PREPARATION_FAILED' });
    process.exitCode = 1; break domains;
  } finally { await client.end(); }
}
if (!prepared) { console.error('DATABASE_MIRROR_NO_CONFIGURED_DOMAINS_PREPARED'); process.exitCode = 1; }
