import { cp, mkdir, readdir } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const backend = join(root, 'apps/backend');
for (const entry of await readdir(join(backend, 'src'), { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(mjs|json)$/.test(entry.name)) continue;
  const source = join(entry.parentPath, entry.name);
  const target = join(backend, 'dist', relative(join(backend, 'src'), source));
  await mkdir(dirname(target), { recursive: true });
  await cp(source, target);
}
