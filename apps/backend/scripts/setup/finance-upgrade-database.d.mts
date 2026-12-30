type FinanceMigrationSelection = { migrations: readonly unknown[]; historyInventory?: never; applyMigrations?: never }
  | { migrations?: undefined; historyInventory: readonly unknown[]; applyMigrations: readonly unknown[] };
export function upgradeFinanceDatabase(options: FinanceMigrationSelection & {
  backendRoot: string; routing: Record<string, unknown>;
  assertStopped(): Promise<void>; scope: 'local-single-core'; runner?: any; mirror?: any; pg?: any; logger?: unknown;
}): Promise<{ schema: 'bonni.finance-database-upgrade/v1'; scope: 'local-single-core'; captureReady: true; targets: Array<{ role: string; applied: number; skipped: number }> }>;
