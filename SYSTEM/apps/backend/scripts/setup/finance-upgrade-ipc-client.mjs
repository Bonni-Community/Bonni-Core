import { financeUpgradeBinding } from './finance-receiver-upgrade.mjs';

export function requestFinanceUpgrade(child, action, input, timeoutMs = 120_000) {
  const binding = financeUpgradeBinding(input);
  if (!child?.connected || !['prepare', 'release'].includes(action)) return Promise.reject(Object.assign(new Error('FINANCE_UPGRADE_IPC_UNAVAILABLE'), { code: 'FINANCE_UPGRADE_IPC_UNAVAILABLE' }));
  return new Promise((resolve, reject) => {
    let timer;
    const finish = (error, value) => {
      clearTimeout(timer); child.off('message', onMessage); child.off('exit', onExit);
      if (error) reject(error); else resolve(value);
    };
    const error = code => Object.assign(new Error(code), { code });
    const onExit = () => finish(error('FINANCE_UPGRADE_IPC_PROCESS_EXITED'));
    const onMessage = message => {
      if (message?.type !== 'BONNI_FINANCE_UPGRADE_RESULT' || message.action !== action) return;
      let actual;
      try { actual = financeUpgradeBinding(message.binding); } catch { return; }
      if (Object.keys(binding).some(key => actual[key] !== binding[key])) return;
      if (message.ok !== true) { finish(error('FINANCE_UPGRADE_REMOTE_FAILED')); return; }
      if (message.state !== (action === 'prepare' ? 'drained' : 'released')) { finish(error('FINANCE_UPGRADE_IPC_STATE_INVALID')); return; }
      finish(null, { state: message.state });
    };
    child.on('message', onMessage); child.once('exit', onExit);
    timer = setTimeout(() => finish(error('FINANCE_UPGRADE_IPC_UNSUPPORTED_OR_TIMEOUT')), Math.max(1, timeoutMs));
    try { child.send({ type: 'BONNI_FINANCE_UPGRADE', action, binding }, failure => { if (failure) finish(error('FINANCE_UPGRADE_IPC_SEND_FAILED')); }); }
    catch { finish(error('FINANCE_UPGRADE_IPC_SEND_FAILED')); }
  });
}
