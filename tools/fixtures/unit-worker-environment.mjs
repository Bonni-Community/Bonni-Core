import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

// Every Node test file runs in a separate process. Its mutable logging state
// must be equally separate; the production log privacy check stays strict.
const base = process.env.BONNI_TEST_UNIT_LOG_ROOT;
if (!base || !path.isAbsolute(base)) throw Error('UNIT_LOG_ROOT_REQUIRED');
const identity = path.resolve(process.argv[1] || 'node-test-runner');
const leaf = createHash('sha256').update(identity).digest('hex').slice(0, 24);
process.env.BONNI_LOG_ROOT = path.join(base, leaf);
mkdirSync(process.env.BONNI_LOG_ROOT, { recursive: true, mode: 0o700 });
