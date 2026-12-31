export type FinanceUpgradeBinding = { requestId: string; updateId: string; manifestSha256: string; nonce: string };
type Module = { key: string; id?: string; version: string; installed?: boolean; enabled?: boolean };
export type FinanceUpgradeJournal = { schema: string; binding: FinanceUpgradeBinding; state: 'quiescing' | 'drained' | 'releasing' | 'released'; modules: Array<{ key: string; id: string; version: string; enabled: boolean }> };
export const FINANCE_UPGRADE_MODULES: readonly string[];
export const FINANCE_UPGRADE_MIGRATION: string;
export function financeUpgradeBinding(value: unknown): FinanceUpgradeBinding;
export function requiresFinanceReceiverUpgrade(compatibility: unknown): boolean;
export function readFinanceReceiverUpgrade(file: string): Promise<FinanceUpgradeJournal | null>;
export function fenceFinanceReceiverUpgradeForRecovery(file: string, input: FinanceUpgradeBinding): Promise<void>;
export function createFinanceReceiverUpgradeGate(options: {
  file: string; listModules(): Promise<Module[]>; setStatus(key: string, status: 'disabled'): Promise<unknown>;
  deactivate(key: string): Promise<unknown>; activate(key: string): Promise<{ ok: boolean }>;
}): { assertMutable(key: string): Promise<void>; recover(): Promise<FinanceUpgradeJournal | null>;
  prepare(input: FinanceUpgradeBinding): Promise<FinanceUpgradeJournal>; release(input: FinanceUpgradeBinding): Promise<FinanceUpgradeJournal> };
