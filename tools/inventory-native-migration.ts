/** Inventory active x source only. This is a migration register, not a parity claim. */
import ts from 'typescript';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve, relative, join } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const source = join(root, 'apps/backend/src');
const entries = await readdir(source, { recursive: true, withFileTypes: true });
const files = entries.filter(entry => entry.isFile() && entry.name.endsWith('.ts')).map(entry => join(entry.parentPath, entry.name)).sort();
const routes: Array<{ file: string; method: string; pathExpression: string; line: number }> = [];
const native: Array<{ file: string; decorator: string; expression: string; line: number }> = [];
for (const path of files) {
  const text = await readFile(path, 'utf8');
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const name = relative(root, path).replaceAll('\\', '/');
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ['get','post','put','patch','delete','head','options','all'].includes(node.expression.name.text)) {
      // Restrict to explicit router/surface variables. Database Map.get etc. are not HTTP routes.
      const target = node.expression.expression.getText(file);
      if (/^(app|router|[a-zA-Z_$][\w$]*(?:Router|Surface))$/.test(target) && node.arguments.length >= 2) routes.push({
        file: name, method: node.expression.name.text.toUpperCase(),
        pathExpression: node.arguments[0]!.getText(file), line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
      });
    }
    if (ts.isDecorator(node) && ts.isCallExpression(node.expression) && ts.isIdentifier(node.expression.expression)
      && ['Controller','Get','Post','Put','Patch','Delete','Head','Options','All'].includes(node.expression.expression.text)) native.push({
        file: name, decorator: node.expression.expression.text,
        expression: node.expression.arguments.map(argument => argument.getText(file)).join(', '),
        line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
      });
    ts.forEachChild(node, visit);
  }
  visit(file);
}
const groups = [...new Set(routes.map(route => route.file))].map(file => ({
  file, routes: routes.filter(route => route.file === file), status: 'Adapter',
  next: 'Capture consumers, exact response/error contracts and access checks; migrate to injected Nest services and DTOs; prove parity before removing adapter.',
}));
const result = { schema: 'bonni.native-migration-inventory/v1', scope: 'Active x backend; migration/typescript excluded',
  limitations: ['Static declarations, not expanded runtime endpoint counts.', 'Dynamic registration and router aliases require runtime comparison.',
    'Existing decorators alone do not prove native business logic or frontend compatibility.'],
  sourceFiles: files.length, adapterDeclarations: routes.length, groups, nativeDeclarations: native };
const destination = join(root, 'docs/native-migration-inventory.json');
if (process.argv.includes('--write')) await writeFile(destination, JSON.stringify(result, null, 2) + '\n');
else assert.deepEqual(JSON.parse(await readFile(destination, 'utf8')), result);
console.info(JSON.stringify({ activeSourceFiles: files.length, adapterFiles: groups.length, adapterDeclarations: routes.length, nativeDeclarations: native.length }));
