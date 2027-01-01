import { financeUpgradeBinding, type FinanceUpgradeBinding } from '../../../scripts/setup/finance-receiver-upgrade.mjs';

/** IPC authority is the existing connected, nonproduction Active fork. This
 * grants no HTTP capability, restored identity or database role. */
export async function handleFinanceUpgradeMessage(message: unknown, ports: {
  authorized(): boolean;
  prepare(binding: FinanceUpgradeBinding): Promise<{ state: string }>;
  release(binding: FinanceUpgradeBinding): Promise<{ state: string }>;
  send(message: unknown): Promise<void>;
}) {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'BONNI_FINANCE_UPGRADE') return false;
  if (!ports.authorized()) return true;
  const input = message as Record<string, unknown>;
  if (Object.keys(input).some(key => !['type', 'action', 'binding'].includes(key)) || !['prepare', 'release'].includes(String(input.action))) return true;
  let binding: FinanceUpgradeBinding;
  try { binding = financeUpgradeBinding(input.binding); } catch { return true; }
  const action = input.action as 'prepare' | 'release';
  let outcome: { ok: boolean; state?: string; code?: string };
  try {
    const result = await ports[action](binding);
    outcome = { ok: true, state: result.state };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    outcome = { ok: false, code: typeof code === 'string' && /^[A-Z0-9_]{1,100}$/.test(code) ? code : 'FINANCE_UPGRADE_FAILED' };
  }
  await ports.send({ type: 'BONNI_FINANCE_UPGRADE_RESULT', action, binding, ...outcome });
  return true;
}
