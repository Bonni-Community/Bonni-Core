import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const state = JSON.parse(await readFile(join(root, 'docs/typescript-sync.json'), 'utf8')) as {
  sourceBranch: string;
  targetBranch: string;
  reviewedMainCommit: string;
  initialMigrationComplete: boolean;
  history: Array<{ sourceCommit: string }>;
};
assert.equal(state.sourceBranch, 'main');
assert.equal(state.targetBranch, 'x');
assert.match(state.reviewedMainCommit, /^[0-9a-f]{40}$/);
assert.ok(state.history.some((entry) => entry.sourceCommit === state.reviewedMainCommit),
  'Für den geprüften main-Commit fehlt ein Eintrag im Übernahmeverlauf.');
const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const main = git(['rev-parse', 'refs/heads/main']);
git(['merge-base', '--is-ancestor', state.reviewedMainCommit, main]);
if (main !== state.reviewedMainCommit) {
  const commits = git(['log', '--oneline', `${state.reviewedMainCommit}..${main}`]);
  const paths = git(['diff', '--name-status', state.reviewedMainCommit, main]);
  console.error('Neue main-Commits sind noch nicht für x abgeglichen. Änderungen übertragen, prüfen und docs/typescript-sync.json aktualisieren.');
  console.error(commits);
  if (paths) console.error(paths);
  process.exitCode = 1;
} else {
  console.info(JSON.stringify({ sourceBranch: 'main', targetBranch: 'x',
    reviewedMainCommit: main, pendingNewCommits: 0,
    initialMigrationComplete: state.initialMigrationComplete,
    scope: 'committed-local-main-changes-since-review' }, null, 2));
}
