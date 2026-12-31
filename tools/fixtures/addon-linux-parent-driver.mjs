import { launchAddonSandbox } from '../../apps/backend/src/platform/module-manager/external-runtime/linux-sandbox.ts';
const sandbox = await launchAddonSandbox({ snapshotRoot: process.argv[2], bootstrapFile: process.argv[3], entry: 'entry.mjs', limits: { wallTimeMs: 5000 } });
sandbox.child.stderr.resume();
sandbox.child.stdout.once('data', () => process.stdout.write(JSON.stringify({ supervisor: sandbox.child.pid, namespace: sandbox.namespacePid }) + '\n'));
sandbox.child.stdin.end();
setInterval(() => {}, 1000);
