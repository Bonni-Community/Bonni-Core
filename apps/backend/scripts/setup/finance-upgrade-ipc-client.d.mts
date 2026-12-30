import type { EventEmitter } from 'node:events';
import type { FinanceUpgradeBinding } from './finance-receiver-upgrade.mjs';
export function requestFinanceUpgrade(child: EventEmitter & { connected?: boolean; send(message: any, callback: (error: Error | null) => void): unknown }, action: 'prepare' | 'release', input: FinanceUpgradeBinding, timeoutMs?: number): Promise<{ state: 'drained' | 'released' }>;
