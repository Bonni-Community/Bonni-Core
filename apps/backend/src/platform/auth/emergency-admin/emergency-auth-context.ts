import { AsyncLocalStorage } from 'node:async_hooks';

// Only Core's emergency listener enters this scope. No HTTP field can create it.
const emergencyAdministration = new AsyncLocalStorage<true>();
export function runWithEmergencyAdministration<T>(work: () => T): T {
  return emergencyAdministration.run(true, work);
}
export function isEmergencyAdministration(): boolean {
  return emergencyAdministration.getStore() === true;
}
