import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { normalizeRuntimeDependencyFiles } from '../tools/normalize-runtime-dependencies.ts';

async function fixture(t: TestContext) {
  const parent = await mkdtemp(join(tmpdir(), 'bonni-dependency-normalization-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'core');
  await mkdir(join(root, 'node_modules'), { recursive: true });
  return { parent, root };
}

test('Build preparation detaches npm hardlinks while preserving exact bytes and executable mode', async t => {
  const { root } = await fixture(t);
  const directory = join(root, 'node_modules', 'esbuild', 'bin');
  await mkdir(directory, { recursive: true });
  const original = join(directory, 'esbuild'), alias = join(root, 'node_modules', 'esbuild-alias');
  const bytes = Buffer.from([0, 1, 2, 255, 0, 65, 66]);
  await writeFile(original, bytes);
  await chmod(original, 0o751);
  await link(original, alias);
  assert.equal((await lstat(original)).nlink, 2);
  assert.equal(normalizeRuntimeDependencyFiles(root), 1);
  for (const filename of [original, alias]) {
    const value = await lstat(filename);
    assert.equal(value.nlink, 1);
    assert.deepEqual(await readFile(filename), bytes);
    assert.equal(value.mode & 0o777, 0o751);
  }
  assert.notEqual((await lstat(original)).ino, (await lstat(alias)).ino);
  assert.equal(normalizeRuntimeDependencyFiles(root), 0);
  assert.ok(!(await readdir(directory)).some(name => name.startsWith('.bonni-dependency-normalize-')));
});

test('An external hardlink retains its inode and bytes while the protected file becomes independent', async t => {
  const { parent, root } = await fixture(t);
  const outside = join(parent, 'external-original'), inside = join(root, 'node_modules', 'binary');
  await writeFile(outside, 'unchanged external bytes');
  await link(outside, inside);
  const previous = await lstat(outside);
  assert.equal(normalizeRuntimeDependencyFiles(root), 1);
  assert.equal((await lstat(outside)).ino, previous.ino);
  assert.equal((await lstat(outside)).nlink, 1);
  assert.notEqual((await lstat(inside)).ino, previous.ino);
  assert.equal(await readFile(outside, 'utf8'), 'unchanged external bytes');
  assert.equal(await readFile(inside, 'utf8'), 'unchanged external bytes');
});

test('Dependency symlinks are left untouched and external target trees are never followed', async t => {
  const { parent, root } = await fixture(t);
  const outside = join(parent, 'external'), linked = join(root, 'node_modules', 'linked');
  await mkdir(outside);
  await writeFile(join(outside, 'first'), 'outside');
  await link(join(outside, 'first'), join(outside, 'second'));
  await symlink(outside, linked, 'dir');
  const previous = await lstat(join(outside, 'first'));
  assert.equal(normalizeRuntimeDependencyFiles(root), 0);
  assert.ok((await lstat(linked)).isSymbolicLink());
  assert.equal((await lstat(join(outside, 'first'))).ino, previous.ino);
  assert.equal((await lstat(join(outside, 'first'))).nlink, 2);
});

test('Optional workspace dependency directories are normalized without requiring absent workspaces', async t => {
  const { root } = await fixture(t);
  const directory = join(root, 'apps', 'backend', 'node_modules', 'native');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'first'), 'native bytes');
  await link(join(directory, 'first'), join(directory, 'second'));
  assert.equal(normalizeRuntimeDependencyFiles(root), 1);
  assert.equal((await lstat(join(directory, 'first'))).nlink, 1);
  assert.equal((await lstat(join(directory, 'second'))).nlink, 1);
});

test('Dependency root and workspace ancestor symlinks are rejected', async t => {
  const { parent, root } = await fixture(t);
  const outside = join(parent, 'external');
  await mkdir(outside);
  await rm(join(root, 'node_modules'), { recursive: true });
  await symlink(outside, join(root, 'node_modules'), 'dir');
  assert.throws(() => normalizeRuntimeDependencyFiles(root), /not a real directory/);
  await rm(join(root, 'node_modules'));
  await mkdir(join(root, 'node_modules'));
  await symlink(outside, join(root, 'apps'), 'dir');
  assert.throws(() => normalizeRuntimeDependencyFiles(root), /not a real directory/);
});

test('Special files in dependency trees are rejected', { skip: process.platform === 'win32' }, async t => {
  const { root } = await fixture(t);
  execFileSync('mkfifo', [join(root, 'node_modules', 'fifo')]);
  assert.throws(() => normalizeRuntimeDependencyFiles(root), /Special files are forbidden/);
});
