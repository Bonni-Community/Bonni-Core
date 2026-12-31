import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(root, 'migration/typescript/SYSTEM/backend/src');
const files = (await readdir(sourceRoot, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
  .map((entry) => relative(sourceRoot, join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
const groups: Record<string, number> = {};
const expressImports: string[] = [];
const routeFiles: string[] = [];
for (const file of files) {
  const group = file.split('/')[0] ?? '(root)';
  groups[group] = (groups[group] ?? 0) + 1;
  const source = await readFile(join(sourceRoot, file), 'utf8');
  if (/from\s+['"]express['"]/.test(source)) expressImports.push(file);
  if (/\.(routes|controller)\.ts$/.test(file)) routeFiles.push(file);
}
const inventory = { scope: 'reference-backend-source', method: 'Static filenames and direct Express imports; not an endpoint parser',
  sourceFiles: files.length, groups, expressImports, routeFiles };
const destination = join(root, 'docs/source-inventory.json');
if (process.argv.includes('--write')) {
  await writeFile(destination, JSON.stringify(inventory, null, 2) + '\n');
} else {
  assert.deepEqual(JSON.parse(await readFile(destination, 'utf8')), inventory);
}
console.info(JSON.stringify({ sourceFiles: files.length, expressImportFiles: expressImports.length,
  routeOrControllerFiles: routeFiles.length, inventoryMatches: true }));
