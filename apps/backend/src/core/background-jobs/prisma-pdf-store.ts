import type { PdfTask, PdfTaskStore } from './pdf-queue.js';

// The worker must receive a domain-scoped client. This store does not expose
// generic database operations or fetch document bytes.
export function createPrismaPdfTaskStore(client: { backgroundPdfTask: any }): PdfTaskStore {
  const model = client.backgroundPdfTask;
  return {
    find: id => model.findUnique({ where: { id } }),
    insert: async task => {
      try { return await model.create({ data: task }); }
      catch (error) {
        if ((error as any)?.code !== 'P2002') throw error;
        const existing = await model.findUnique({ where: { id: task.id } });
        if (!existing) throw error;
        return existing;
      }
    },
    pending: ids => model.findMany({ where: { ...(ids ? { id: { in: [...ids] } } : {}), status: { in: ['PENDING', 'FAILED', 'PROCESSING'] }, attemptCount: { lt: 5 },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] }, orderBy: { createdAt: 'asc' }, take: 100 }),
    claim: async (id, leaseToken) => (await model.updateMany({ where: { id, status: { not: 'COMPLETED' }, attemptCount: { lt: 5 },
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] }, data: {
        status: 'PROCESSING', leaseToken, leaseUntil: new Date(Date.now() + 10 * 60_000), attemptCount: { increment: 1 },
      } })).count === 1,
    complete: async (id, leaseToken, resultRef) => (await model.updateMany({ where: { id, leaseToken, status: 'PROCESSING', leaseUntil: { gt: new Date() } },
      data: { status: 'COMPLETED', resultRef, leaseToken: null, leaseUntil: null, lastErrorCode: null } })).count === 1,
    fail: async (id, leaseToken) => { await model.updateMany({ where: { id, leaseToken, status: 'PROCESSING' },
      data: { status: 'FAILED', leaseToken: null, leaseUntil: null, lastErrorCode: 'PDF_PROCESSING_FAILED' } }); },
  };
}
