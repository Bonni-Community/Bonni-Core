import { AsyncLocalStorage } from 'node:async_hooks';

/** Host-only continuation authority. No callable capability is exposed in a
 * module's public context or persisted in SQL/Redis. */
export type ProcessingJobAuthorization = Readonly<{
  moduleKey: string;
  accountId: string;
  assertAuthorized(): Promise<void>;
}>;
const context = new AsyncLocalStorage<ProcessingJobAuthorization>();
export function withProcessingJobAuthorization<T>(value: ProcessingJobAuthorization, work: () => T): T {
  return context.run(Object.freeze({ ...value }), work);
}
export function getProcessingJobAuthorization() { return context.getStore(); }
