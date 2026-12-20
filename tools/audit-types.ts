import ts from 'typescript';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const groups = [
  ['backend', 'apps/backend/src', 'apps/backend/tsconfig.json'],
  ['frontend', 'apps/frontend/src', 'apps/frontend/tsconfig.json'],
  ['api', 'apps/api/src', 'apps/api/tsconfig.json'],
  ['transport', 'packages/http/src', 'packages/http/tsconfig.json'],
  ['contracts', 'packages/contracts/src', 'packages/contracts/tsconfig.json'],
] as const;
const result: Array<Record<string, unknown>> = [];
for (const [name, sourceDirectory, configFile] of groups) {
  const directory = join(root, sourceDirectory);
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile() && /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/.test(entry.name)).map(entry => join(entry.parentPath, entry.name)).sort();
  const config = ts.readConfigFile(join(root, configFile), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(join(root, configFile)));
  const program = ts.createProgram(parsed.fileNames, { ...parsed.options, noEmit: true });
  const checked = new Set(program.getSourceFiles().map(source => resolve(source.fileName)));
  const checker = program.getTypeChecker();
  const rows: Array<Record<string, unknown>> = [];
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    const source = program.getSourceFile(file) || ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    let explicitAny = 0, asAny = 0, inferredAnyDeclarations = 0;
    const visit = (node: ts.Node) => {
      if (node.kind === ts.SyntaxKind.AnyKeyword) explicitAny++;
      if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && node.type.kind === ts.SyntaxKind.AnyKeyword) asAny++;
      if (checked.has(file) && (ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isPropertySignature(node))) {
        if (!node.type && (checker.getTypeAtLocation(node).flags & ts.TypeFlags.Any)) inferredAnyDeclarations++;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    rows.push({ path: relative(root, file).replaceAll('\\', '/'), checkedByConfiguredProgram: checked.has(file),
      declaration: /\.d\.[cm]?ts$/.test(file), javaScript: /\.[cm]?jsx?$/.test(file), explicitAny, asAny, inferredAnyDeclarations,
      noCheck: /\/\/\s*@ts-nocheck\b/.test(text), ignoredErrors: (text.match(/@ts-ignore\b/g) || []).length,
      expectedErrors: (text.match(/@ts-expect-error\b/g) || []).length });
  }
  const allBackend = name === 'backend' ? ts.createProgram(files.filter(file => /\.[cm]?ts$/.test(file)), { ...parsed.options, noEmit: true }) : null;
  const diagnostics = (allBackend ? ts.getPreEmitDiagnostics(allBackend) : ts.getPreEmitDiagnostics(program)).filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error);
  const errors = diagnostics.map(diagnostic => ({ path: diagnostic.file ? relative(root, diagnostic.file.fileName).replaceAll('\\', '/') : configFile,
    line: diagnostic.file && diagnostic.start !== undefined ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : null,
    code: diagnostic.code, message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n') }));
  const summary = { name, sourceFiles: rows.length, javaScriptFiles: rows.filter(row => row.javaScript).length,
    declarationFiles: rows.filter(row => row.declaration).length,
    filesOutsideConfiguredProgram: rows.filter(row => !row.checkedByConfiguredProgram && !row.javaScript).map(row => row.path),
    explicitAny: rows.reduce((sum, row) => sum + Number(row.explicitAny), 0),
    anyCasts: rows.reduce((sum, row) => sum + Number(row.asAny), 0),
    inferredAnyDeclarations: rows.reduce((sum, row) => sum + Number(row.inferredAnyDeclarations), 0),
    noCheckFiles: rows.filter(row => row.noCheck).map(row => row.path),
    strict: parsed.options.strict === true, checkJs: parsed.options.checkJs === true,
    diagnosticsWhenCheckingEveryBackendTsFile: allBackend ? errors.length : null,
    configuredDiagnostics: allBackend ? ts.getPreEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error).length : errors.length,
    rows, errors };
  result.push(summary);
  const { rows: _rows, errors: _errors, ...printable } = summary;
  console.info(JSON.stringify(printable));
}
const totalAny = result.reduce((sum, group) => sum + Number(group.explicitAny), 0);
const typescriptSourceCoverageComplete = result.every(group => group.strict === true && (group.noCheckFiles as string[]).length === 0
  && (group.filesOutsideConfiguredProgram as string[]).length === 0 && Number(group.configuredDiagnostics) === 0);
const fullyTyped = typescriptSourceCoverageComplete && totalAny === 0 && result.every(group => Number(group.javaScriptFiles) === 0);
const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { version: string };
const output = { release: metadata.version,
  scope: 'active-owned-workspace-sources; excludes migration references, generated output, tests, setup scripts and bundled third-party code',
  fullyTyped, typescriptSourceCoverageComplete, totalExplicitAny: totalAny, groups: result };
await mkdir(join(root, 'docs/verification'), { recursive: true });
await writeFile(join(root, 'docs/verification/type-audit.json'), JSON.stringify(output, null, 2) + '\n');
console.info(JSON.stringify({ fullyTyped, typescriptSourceCoverageComplete, totalExplicitAny: totalAny }));
if (!typescriptSourceCoverageComplete) process.exitCode = 1;
