import path from 'node:path';
import {canonical, readFile, sha256} from '../apps/app-package.mjs';

export const HUB_MODELS = Object.freeze(['InventoryRecord', 'Mutation', 'Product', 'ProductComponent', 'StockItem', 'TreeRecord']);
export const HUB_DELEGATES = Object.freeze(['inventoryRecord', 'mutation', 'product', 'productComponent', 'stockItem', 'treeRecord']);
export const HUB_PRISMA_FILES = Object.freeze(['inventory.prisma', 'products.prisma', 'tree.prisma']);
const fail = code => { throw Object.assign(new Error(code), {code}); };
const same = (a, b) => canonical(a) === canonical(b);

// Inspect the fixed compiled Hub module layout without evaluating add-on code.
// The signed inventory owns every path; comments cannot declare an import or a
// provider contract, and an unrelated file cannot supply missing entry evidence.
function jsTokens(source) {
  const tokens = [];
  for (let i = 0; i < source.length;) {
    const c = source[i];
    if (/\s/u.test(c)) { i++; continue; }
    if (source.startsWith('//', i)) { const end = source.indexOf('\n', i + 2); i = end < 0 ? source.length : end + 1; continue; }
    if (source.startsWith('/*', i)) { const end = source.indexOf('*/', i + 2); if (end < 0) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE'); i = end + 2; continue; }
    if (c === '"' || c === "'") {
      const quote = c; let value = '', escaped = false, closed = false; i++;
      while (i < source.length) {
        const next = source[i++];
        if (next === quote) { closed = true; break; }
        if (next === '\\') { escaped = true; if (i < source.length) value += next + source[i++]; }
        else value += next;
      }
      if (!closed) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
      tokens.push({ kind: 'string', value, escaped }); continue;
    }
    // The current TypeScript producer emits plain ESM for these four files.
    // Template contents are not parsed as code or accepted as import evidence.
    if (c === '`') {
      let closed = false; i++;
      while (i < source.length) { const next = source[i++]; if (next === '\\') i++; else if (next === '`') { closed = true; break; } }
      if (!closed) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
      tokens.push({ kind: 'template', value: '' }); continue;
    }
    const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*/u.exec(source.slice(i));
    if (identifier) { tokens.push({ kind: 'identifier', value: identifier[0] }); i += identifier[0].length; continue; }
    tokens.push({ kind: 'punctuation', value: c }); i++;
  }
  return tokens;
}

function staticImports(tokens) {
  const imports = []; let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.kind === 'punctuation' && ['{', '(', '['].includes(token.value)) depth++;
    if (token.kind === 'punctuation' && ['}', ')', ']'].includes(token.value)) depth--;
    if (depth !== 0 || token.kind !== 'identifier' || !['import', 'export'].includes(token.value)) continue;
    const next = tokens[i + 1];
    if (token.value === 'import' && next?.kind === 'string') {
      if (next.escaped) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
      imports.push({ source: next.value, bindings: new Map() }); continue;
    }
    if (token.value === 'import' && ['(', '.'].includes(next?.value)) continue;
    let from = i + 1;
    while (from < tokens.length && tokens[from].value !== ';'
      && !(tokens[from].kind === 'identifier' && tokens[from].value === 'from')) from++;
    if (tokens[from]?.value !== 'from') continue;
    const source = tokens[from + 1];
    if (source?.kind !== 'string' || source.escaped) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
    const bindings = new Map();
    if (token.value === 'import' && next?.value === '{') {
      let at = i + 2;
      while (at < from && tokens[at].value !== '}') {
        if (tokens[at].value === ',') { at++; continue; }
        const imported = tokens[at++];
        if (imported.kind !== 'identifier') fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
        let local = imported.value;
        if (tokens[at]?.value === 'as') { at++; const alias = tokens[at++]; if (alias?.kind !== 'identifier') fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE'); local = alias.value; }
        bindings.set(imported.value, local);
      }
    }
    imports.push({ source: source.value, bindings });
  }
  return imports;
}

export async function assertHubRuntimeLayout(root, tree, entryPath) {
  const present = new Set(tree.files.map(file => file.path));
  async function inspect(relative) {
    if (!present.has(relative)) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
    const source = (await readFile(path.join(root, relative), 1024 * 1024)).toString('utf8');
    const tokens = jsTokens(source), imports = staticImports(tokens);
    for (const imported of imports) {
      if (!imported.source.startsWith('.')) continue;
      if (/[\\%?#\x00-\x1f]/u.test(imported.source)) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(relative), imported.source));
      if (resolved === '..' || resolved.startsWith('../') || !present.has(resolved)) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
    }
    return { source, tokens, imports };
  }
  const entry = await inspect(entryPath);
  // Keep the original single-file ABI for existing certified Hub publishers.
  if (['registerModule', 'hub.products/v2', 'hub.tree/v1', 'hub.inventory/v1'].every(value => entry.source.includes(value))) return;
  if (entryPath !== 'backend/dist/registerModule.js') fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
  const module = await inspect('backend/dist/hub.module.js');
  const service = await inspect('backend/dist/application/hub.service.js');
  const ports = await inspect('backend/dist/infrastructure/core-ports.js');
  const named = (file, source, name) => file.imports.some(value => value.source === source && value.bindings.get(name) === name);
  if (!named(entry, './hub.module.js', 'HubModule')
      || !named(entry, './application/hub.service.js', 'HubService')
      || !named(entry, './infrastructure/core-ports.js', 'requireHubRegistrationContext')
      || !named(module, './application/hub.service.js', 'HubService')
      || !named(module, './infrastructure/core-ports.js', 'CORE_PORTS')
      || !named(service, '../infrastructure/core-ports.js', 'CORE_PORTS')
      || !entry.tokens.some(token => token.kind === 'identifier' && token.value === 'registerModule')
      || !ports.tokens.some(token => token.kind === 'identifier' && token.value === 'requireHubRegistrationContext')
      || !['hub.products/v2', 'hub.tree/v1', 'hub.inventory/v1'].every(value => ports.tokens.some(token => token.kind === 'string' && !token.escaped && token.value === value))) {
    fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
  }
}

export function assertHubManifest(pkg, manifest, minimumCoreVersion) {
  const db = manifest?.metadata?.database;
  if (pkg?.name !== 'bonni-addon-hub' || pkg.type !== 'module' || !/^\d+\.\d+\.\d+$/u.test(pkg.version || '')
      || manifest?.key !== 'addon.hub' || manifest.kind !== 'addon' || manifest.version !== pkg.version
      || minimumCoreVersion !== '0.1.24' || manifest.compatibility?.minimumCoreVersion !== minimumCoreVersion
      || manifest.compatibility?.maximumCoreVersion !== minimumCoreVersion
      || manifest.backend?.entry !== 'backend/dist/registerModule.js' || manifest.frontend != null
      || manifest.prisma?.source !== 'prisma'
      || !same(manifest.provides, ['addon.hub', 'hub.products', 'hub.tree', 'hub.inventory', 'hub.inventory.asset-reservations'])
      || !same(manifest.dependsOn, ['core.hub-provider', 'core.hub-tree-provider', 'core.hub-inventory-provider'])
      || !same(manifest.permissions, {provides: ['hub.products.read', 'hub.products.write', 'hub.stock.read', 'hub.stock.write', 'hub.stock.reserve'], requires: []})
      || !same(manifest.navigation, []) || db?.mode !== 'scoped-v1' || db.domain !== 'hub'
      || !same(Object.keys(db).sort(), ['delegates', 'domain', 'mode'])
      || !Array.isArray(db.delegates) || !same([...db.delegates].sort(), HUB_DELEGATES)
      || !same(pkg.peerDependencies, {'@nestjs/common': '^11.2.12', '@nestjs/core': '^11.2.12', 'reflect-metadata': '^0.2.2', rxjs: '^7.8.2'})
      || Object.keys(pkg.dependencies || {}).length) fail('ADDON_PUBLISH_HUB_IDENTITY_INVALID');
}

export function assertHubModels(models) {
  if (typeof models !== 'string' || Buffer.byteLength(models) > 1024 * 1024
      || /^\s*(?:generator|datasource|enum|type|view)\s/um.test(models)
      || /@@(?:map|schema)\s*\(|\b(?:Unsupported|dbgenerated)\s*\(/u.test(models)) fail('ADDON_PUBLISH_HUB_MODELS_INVALID');
  const names = [...models.matchAll(/^\s*model\s+([A-Za-z][A-Za-z0-9_]*)\s*\{/gmu)].map(match => match[1]).sort();
  if (!same(names, HUB_MODELS)) fail('ADDON_PUBLISH_HUB_MODELS_INVALID');
}

// Hub-only validation of Prisma schema DDL. It has no application dependency.
export function isHubReleaseInstallSql(sql) {
  if (typeof sql !== 'string' || !sql.trim() || sql.length > 4 * 1024 * 1024) return false;
  const commands = sql.trim().split(/^-- (?:CreateTable|CreateIndex|AddForeignKey)[ \t]*\r?$/mu);
  if (commands.length < 2 || commands.length > 5000 || commands.shift().trim()) return false;
  const allowed = new Set(HUB_MODELS);
  if (!commands.every(chunk => {
    const statement = chunk.trim();
    const match = /^(?:CREATE TABLE "([A-Za-z][A-Za-z0-9_]{0,62})" \(|CREATE (?:UNIQUE )?INDEX "[A-Za-z0-9_]+" ON "([A-Za-z][A-Za-z0-9_]{0,62})"[ (]|ALTER TABLE "([A-Za-z][A-Za-z0-9_]{0,62})" ADD CONSTRAINT "[A-Za-z0-9_]+" FOREIGN KEY \()/u.exec(statement);
    if (!match || !allowed.has(match[1] || match[2] || match[3])) return false;
    const references = statement.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/gu, token => ' '.repeat(token.length));
    for (const occurrence of references.matchAll(/\bREFERENCES\b/giu)) {
      const target = /^REFERENCES\s+"([A-Za-z][A-Za-z0-9_]{0,62})"\s*\(/iu.exec(statement.slice(occurrence.index));
      if (!target || !allowed.has(target[1])) return false;
    }
    const masked = statement.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/gu, '_');
    return /^[^;]+;$/u.test(masked) && !/["'$\\]|\/\*|--|\.\s*[_A-Za-z]|[_A-Za-z]\s*\.|\b(?:EXECUTE|COPY|CALL|TRUNCATE|DROP|GRANT|REVOKE|SELECT|REFERENCES\s+pg_)\b/iu.test(masked);
  })) return false;
  const created = [...sql.matchAll(/^CREATE TABLE "([A-Za-z][A-Za-z0-9_]{0,62})" \(/gmu)].map(match => match[1]).sort();
  return same(created, HUB_MODELS);
}

/** Read public payload bytes only. Never import an addon or generated client. */
export async function validateHubAddonPayload(root, tree, pkg, manifest) {
  assertHubManifest(pkg, manifest, '0.1.24');
  const present = new Set(tree.files.filter(file => file.sizeBytes > 0).map(file => file.path));
  const required = ['package.json', 'package-lock.json', 'module.manifest.json', 'APP-DATABASE.json',
    'backend/dist/registerModule.js', 'backend/dist/hub.module.js', 'backend/dist/application/hub.service.js',
    'contracts/products-v2.js', 'contracts/tree-v1.js', 'contracts/inventory-v1.js',
    'database/install.sql', 'database/models.prisma', 'database/PRISMA-LICENSE.txt',
    ...HUB_PRISMA_FILES.map(file => 'prisma/' + file),
    ...['index.js', 'index.d.ts', 'package.json', 'schema.prisma', 'runtime/client.js', 'query_compiler_bg.js', 'query_compiler_bg.wasm'].map(file => 'database/client/' + file)];
  if (required.some(file => !present.has(file))) fail('ADDON_PUBLISH_HUB_RUNTIME_INCOMPLETE');
  const read = relative => readFile(path.join(root, relative), 64 * 1024 * 1024);
  const lock = JSON.parse(await read('package-lock.json'));
  if (lock.name !== pkg.name || lock.version !== pkg.version || lock.packages?.['']?.name !== pkg.name
      || lock.packages[''].version !== pkg.version) fail('ADDON_PUBLISH_HUB_IDENTITY_INVALID');
  const data = JSON.parse(await read('APP-DATABASE.json'));
  if (!same(Object.keys(data).sort(), ['appId', 'client', 'domain', 'modelsSha256', 'prismaVersion', 'schema', 'sqlSha256'])
      || data.schema !== 'bonni.app-database/v1' || data.appId !== 'HUB' || data.domain !== 'hub'
      || data.prismaVersion !== '6.19.3' || data.client !== 'database/client/index.js') fail('ADDON_PUBLISH_HUB_DATABASE_INVALID');
  const sql = await read('database/install.sql'), models = await read('database/models.prisma');
  const source = Buffer.from((await Promise.all(HUB_PRISMA_FILES.map(file => read('prisma/' + file)))).map(bytes => bytes.toString('utf8')).join('\n'));
  if (sha256(sql) !== data.sqlSha256 || sha256(models) !== data.modelsSha256 || !source.equals(models)) fail('ADDON_PUBLISH_HUB_DATABASE_CHANGED');
  assertHubModels(models.toString('utf8'));
  if (!isHubReleaseInstallSql(sql.toString('utf8'))) fail('ADDON_PUBLISH_HUB_SQL_NOT_ISOLATED');
  const clientPkg = JSON.parse(await read('database/client/package.json'));
  const client = (await read('database/client/index.js')).toString('utf8');
  if (clientPkg.version !== data.prismaVersion || !client.includes('6.19.3') || !client.includes('PrismaClient')
      || HUB_MODELS.some(model => !client.includes(model))) fail('ADDON_PUBLISH_HUB_CLIENT_INVALID');
  const generatedSchema = (await read('database/client/schema.prisma')).toString('utf8');
  const generatedModels = generatedSchema.slice(generatedSchema.search(/^\s*model\s/mu));
  assertHubModels(generatedModels);
  const tokens = value => [...value.matchAll(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|[A-Za-z_][A-Za-z0-9_]*|-?\d+(?:\.\d+)?|[^\s]/gu)]
    .map(match => match[0]).filter(token => !token.startsWith('//') && !token.startsWith('/*'));
  if (!same(tokens(generatedModels), tokens(models.toString('utf8'))) || !/engineType\s*=\s*"client"/u.test(generatedSchema)) fail('ADDON_PUBLISH_HUB_CLIENT_INVALID');
  await assertHubRuntimeLayout(root, tree, manifest.backend.entry);
}
