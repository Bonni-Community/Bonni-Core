import { PrismaClient } from '@prisma/client';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createOutboxDispatcher, type OutboxStore } from '@bonni/outbox';

// Test child: the public store port is gated after the real target handler
// returns. SIGKILL discards the private receipt map before any source ACK.
try {
  const root = process.env.BONNI_FINANCE_TEST_KONTOR_ROOT!, generated = process.env.BONNI_FINANCE_TEST_KONTOR_FIXTURE!;
  const requireClient = createRequire(path.join(generated, 'client/index.js')), namespace = requireClient('./index.js');
  const core = new PrismaClient({ datasources: { db: { url: process.env.BONNI_FINANCE_WORKER_CORE_URL! } } });
  const kontor = new namespace.PrismaClient({ datasources: { db: { url: process.env.BONNI_FINANCE_WORKER_KONTOR_URL! } } });
  const { createModuleDatabaseRuntime } = await import('../../apps/backend/dist/platform/module-manager/loader/module-database-runtime.js');
  const { createDomainMessageFinanceAdapter, createModuleDomainMessageRuntime } = await import('../../apps/backend/dist/core/domain-messages/domain-message-runtime.js');
  const { default: manifest } = await import(pathToFileURL(path.join(root, 'manifest.ts')).href);
  const { bindDatabaseClient } = await import(pathToFileURL(path.join(root, 'backend/src/database-contract.ts')).href);
  const { processHocketReceivable } = await import(pathToFileURL(path.join(root, 'backend/src/modules/hocket-settlement-service.ts')).href);
  const scope = createModuleDatabaseRuntime('app.kontorapp', kontor, manifest, () => ({ database: namespace.Prisma.DbNull, json: namespace.Prisma.JsonNull }));
  if (scope.mode !== 'scoped-v1') throw Error('FINANCE_KONTOR_SCOPED_DATABASE_REQUIRED');
  const target = bindDatabaseClient(scope.client, scope.jsonNulls), reverse = createModuleDomainMessageRuntime('app.kontorapp', core);
  const registration = { moduleKey: 'app.kontorapp', inFlight: new Set<Promise<unknown>>(), handler: (input: any) => processHocketReceivable(target, reverse,
    { async get() { return { organizationId: 'finance-creditor', tenantId: 'finance-creditor' }; } }, input) };
  const transport = createDomainMessageFinanceAdapter(core, { handlerFor: protocol => protocol === 'bonni.finance.kontor.hocket-settlement.released/v1' ? registration : undefined });
  const gated: OutboxStore = { ...transport.store, async delivered(...args) {
    process.send?.({ code: 'BEFORE_CORE_ACK' });
    const keepAlive = setInterval(() => undefined, 60_000);
    await new Promise<void>(() => undefined); clearInterval(keepAlive); return transport.store.delivered(...args);
  } };
  const saved = await (core as any).financeOutboxEvent.findUniqueOrThrow({ where: { eventId: process.env.BONNI_FINANCE_WORKER_EVENT_ID } });
  const dispatcher = createOutboxDispatcher(gated, { intervalMs: 3_600_000 });
  dispatcher.register({ channel: 'FINANCE_SYNC', target: saved.target }, transport.deliver); await dispatcher.drain();
  const failed = await core.domainMessage.findUniqueOrThrow({ where: { id: process.env.BONNI_FINANCE_WORKER_EVENT_ID! } });
  throw Object.assign(Error('FINANCE_WORKER_MISSED_ACK_GATE'), { code: failed.lastErrorCode || 'FINANCE_WORKER_MISSED_ACK_GATE' });
} catch (error) {
  const supplied = (error as { code?: unknown })?.code;
  process.send?.({ code: 'WORKER_FAILED', errorCode: typeof supplied === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(supplied) ? supplied : 'FINANCE_WORKER_FAILED' }); process.exitCode = 1;
}
