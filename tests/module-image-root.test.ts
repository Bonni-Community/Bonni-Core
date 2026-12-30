import assert from 'node:assert/strict';
import test from 'node:test';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createModuleImageStore } from '../apps/backend/src/platform/module-manager/security/module-image-root.ts';
async function fixture() { const root = await mkdtemp(path.join(tmpdir(), 'bonni-image-store-test-')); await chmod(root, 0o700); return root; }
const missing = async (file: string) => assert.rejects(lstat(file), { code: 'ENOENT' });
test('image reservations are synchronous, separate by kind, and stay charged until confirmed deletion', async () => {
  const root = await fixture(), store = createModuleImageStore({ configuredRoot: root });
  try {
    const first = store.allocate('first-party', 2 * 1024 ** 3), external = store.allocate('external', 512 * 1024 ** 2);
    assert.equal(store.status().allocations, 2);
    assert.throws(() => store.allocate('first-party', 1), { code: 'MODULE_IMAGE_CAPACITY' });
    assert.throws(() => store.allocate('external', 1), { code: 'MODULE_IMAGE_CAPACITY' });
    const [a, b] = await Promise.all([first, external]);
    let completed = false; const sealing = store.seal().then(() => { completed = true; });
    assert.throws(() => store.allocate('external', 0), { code: 'MODULE_IMAGE_PREPARATION_CLOSED' });
    await new Promise(resolve => setImmediate(resolve)); assert.equal(completed, false);
    a.finish(); b.finish(); await sealing;
    await store.disposeKind('first-party'); assert.equal(store.status().externalBytes, 512 * 1024 ** 2);
    await missing(a.root); await store.dispose(); await missing(b.root); assert.equal(store.status().allocations, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('failed or falsely successful deletion retains its lease and can be retried', async () => {
  const root = await fixture(); let remove = false;
  const store = createModuleImageStore({ configuredRoot: root, removeRoot: async target => { if (remove) await rm(target, { recursive: true }); } });
  try {
    const image = await store.allocate('external', 12); image.finish(); await store.seal();
    await assert.rejects(image.dispose(), { code: 'MODULE_IMAGE_CLEANUP_UNCONFIRMED' });
    assert.equal(store.status().externalBytes, 12); assert.equal(store.status().allocations, 1);
    await assert.rejects(store.dispose(), { code: 'MODULE_IMAGE_CLEANUP_UNCONFIRMED' });
    remove = true; await image.dispose(); assert.equal(store.status().externalBytes, 0); await store.dispose();
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('only the store own inode is removed; foreign generations and dependency aliases survive', async () => {
  const root = await fixture(), dependency = await fixture(); const foreign = path.join(root, 'process-old');
  await mkdir(foreign); await writeFile(path.join(foreign, 'sentinel'), 'FOREIGN'); await writeFile(path.join(dependency, 'sentinel'), 'DEPENDENCY');
  const store = createModuleImageStore({ configuredRoot: root });
  try {
    const image = await store.allocate('first-party', 0); await symlink(dependency, path.join(image.root, 'node_modules'));
    await chmod(image.root, 0o500); image.finish(); await store.seal(); await store.dispose();
    assert.equal(await readFile(path.join(foreign, 'sentinel'), 'utf8'), 'FOREIGN');
    assert.equal(await readFile(path.join(dependency, 'sentinel'), 'utf8'), 'DEPENDENCY');
  } finally { await rm(root, { recursive: true, force: true }); await rm(dependency, { recursive: true, force: true }); }
});
test('replacement inode is retained and cleanup refuses to pretend the old lease has drained', async () => {
  const root = await fixture(), store = createModuleImageStore({ configuredRoot: root });
  try {
    const image = await store.allocate('external', 8); image.finish();
    const { rename } = await import('node:fs/promises');
    await rename(image.root, image.root + '-old'); await mkdir(image.root); await writeFile(path.join(image.root, 'replacement'), 'OWNED_BY_SOMEONE_ELSE');
    await store.seal(); await assert.rejects(store.dispose(), { code: 'MODULE_IMAGE_CLEANUP_UNCONFIRMED' });
    assert.equal(await readFile(path.join(image.root, 'replacement'), 'utf8'), 'OWNED_BY_SOMEONE_ELSE');
    assert.equal(store.status().externalBytes, 8);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('configured roots require canonical private owned directories; final disposal requires seal', async () => {
  const root = await fixture(), link = root + '-link';
  try {
    const store = createModuleImageStore({ configuredRoot: root });
    await assert.rejects(store.dispose(), { code: 'MODULE_IMAGE_PREPARATION_OPEN' });
    await chmod(root, 0o755);
    await assert.rejects(createModuleImageStore({ configuredRoot: root }).allocate('external', 0), { code: 'MODULE_IMAGE_ROOT_INVALID' });
    await chmod(root, 0o700); await symlink(root, link);
    await assert.rejects(createModuleImageStore({ configuredRoot: link }).allocate('external', 0), { code: 'MODULE_IMAGE_ROOT_INVALID' });
    await assert.rejects(createModuleImageStore({ configuredRoot: '' }).allocate('external', 0), { code: 'MODULE_IMAGE_ROOT_INVALID' });
  } finally { await rm(link, { force: true }); await rm(root, { recursive: true, force: true }); }
});

test('a replaced process lifetime directory is never traversed or removed', async () => {
  const root = await fixture(), store = createModuleImageStore({ configuredRoot: root });
  try {
    const image = await store.allocate('external', 4); image.finish();
    const lifetime = store.status().root!;
    const { rename } = await import('node:fs/promises');
    await rename(lifetime, lifetime + '-original'); await mkdir(lifetime); await writeFile(path.join(lifetime, 'sentinel'), 'REPLACEMENT');
    await store.seal(); await assert.rejects(store.dispose(), { code: 'MODULE_IMAGE_CLEANUP_UNCONFIRMED' });
    assert.equal(await readFile(path.join(lifetime, 'sentinel'), 'utf8'), 'REPLACEMENT');
    assert.equal(store.status().allocations, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
