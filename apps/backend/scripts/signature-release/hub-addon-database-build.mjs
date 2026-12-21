import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {plainDirectory, readFile, sha256} from '../apps/app-package.mjs';
import {HUB_MODELS, HUB_PRISMA_FILES, assertHubManifest, assertHubModels, isHubReleaseInstallSql} from './hub-addon-release-contract.mjs';

const run = promisify(execFile);
const fail = code => { throw Object.assign(new Error(code), {code}); };

/** Builder-only: Hub is an independent addon, never an app profile. */
export async function buildHubAddonDatabase({addonRoot, backendRoot}) {
  addonRoot = await plainDirectory(addonRoot); backendRoot = await plainDirectory(backendRoot);
  const pkg = JSON.parse(await readFile(path.join(addonRoot, 'package.json')));
  const manifest = JSON.parse(await readFile(path.join(addonRoot, 'module.manifest.json')));
  assertHubManifest(pkg, manifest, '0.1.24');
  await plainDirectory(path.join(addonRoot, 'prisma'));
  const parts = await Promise.all(HUB_PRISMA_FILES.map(file => readFile(path.join(addonRoot, 'prisma', file))));
  const models = parts.map(bytes => bytes.toString('utf8')).join('\n');
  assertHubModels(models);
  for (const file of ['database', 'APP-DATABASE.json']) if (await fs.lstat(path.join(addonRoot, file)).then(() => true, error => {
    if (error.code === 'ENOENT') return false; throw error;
  })) fail('ADDON_PUBLISH_HUB_DATABASE_CONFLICT');
  const require = createRequire(path.join(backendRoot, 'package.json'));
  let cli;
  try {
    if (require('@prisma/client/package.json').version !== '6.19.3' || require('prisma/package.json').version !== '6.19.3') fail('ADDON_PUBLISH_HUB_BUILDER_VERSION_UNSUPPORTED');
    cli = require.resolve('prisma/build/index.js');
  } catch { fail('ADDON_PUBLISH_HUB_BUILDER_VERSION_UNSUPPORTED'); }
  const work = await fs.mkdtemp(path.join(backendRoot, '.bonni-hub-build-'));
  try {
    const schema = 'generator client {\n provider = "prisma-client-js"\n output = "./client"\n engineType = "client"\n}\ndatasource db {\n provider = "postgresql"\n url = env("DATABASE_URL")\n}\n' + models;
    const schemaFile = path.join(work, 'schema.prisma'); await fs.writeFile(schemaFile, schema, {flag: 'wx'});
    const env = {...process.env, PRISMA_GENERATE_SKIP_AUTOINSTALL: 'true', DATABASE_URL: 'postgresql://unused:unused@localhost:5432/unused'};
    delete env.NODE_OPTIONS; delete env.NODE_PATH;
    const options = {cwd: backendRoot, env, timeout: 180000, maxBuffer: 4 * 1024 * 1024, windowsHide: true};
    await run(process.execPath, [cli, 'generate', '--schema', schemaFile], options);
    // Only builder-generated code is inspected here; no addon runtime executes.
    const generated = require(path.join(work, 'client/index.js'));
    const dmmf = generated.Prisma?.dmmf?.datamodel;
    if (generated.Prisma?.prismaVersion?.client !== '6.19.3' || typeof generated.PrismaClient !== 'function'
        || !Array.isArray(dmmf?.models) || dmmf.models.length !== HUB_MODELS.length
        || JSON.stringify(dmmf.models.map(model => model.name).sort()) !== JSON.stringify(HUB_MODELS)
        || dmmf.models.some(model => model.dbName != null || model.schema != null)
        || dmmf.enums?.length) fail('ADDON_PUBLISH_HUB_MODELS_INVALID');
    const sqlFile = path.join(work, 'install.sql');
    await run(process.execPath, [cli, 'migrate', 'diff', '--from-empty', '--to-schema-datamodel', schemaFile, '--script', '--output', sqlFile], options);
    const sql = (await fs.readFile(sqlFile, 'utf8')).replace(/^-- CreateSchema\r?\nCREATE SCHEMA IF NOT EXISTS "public";\r?\n/u, '');
    if (!isHubReleaseInstallSql(sql)) fail('ADDON_PUBLISH_HUB_SQL_NOT_ISOLATED');
    const output = path.join(addonRoot, 'database'); await fs.mkdir(output, {mode: 0o700});
    await fs.cp(path.join(work, 'client'), path.join(output, 'client'), {recursive: true, errorOnExist: true, force: false});
    for (const leaf of await fs.readdir(path.join(output, 'client'))) if (leaf.endsWith('.js')) {
      const file = path.join(output, 'client', leaf); let text = await fs.readFile(file, 'utf8');
      text = text.split(JSON.stringify(work).slice(1, -1)).join('.').split(path.basename(work)).join('database');
      await fs.writeFile(file, text);
    }
    await fs.copyFile(require.resolve('@prisma/client/LICENSE'), path.join(output, 'PRISMA-LICENSE.txt'));
    await fs.writeFile(path.join(output, 'install.sql'), sql, {flag: 'wx'});
    await fs.writeFile(path.join(output, 'models.prisma'), models, {flag: 'wx'});
    const data = {schema: 'bonni.app-database/v1', appId: 'HUB', domain: 'hub', prismaVersion: '6.19.3',
      modelsSha256: sha256(models), sqlSha256: sha256(sql), client: 'database/client/index.js'};
    await fs.writeFile(path.join(addonRoot, 'APP-DATABASE.json'), JSON.stringify(data, null, 2) + '\n', {flag: 'wx', mode: 0o600});
    return {addonId: 'HUB', domain: 'hub', models: [...HUB_MODELS], modelsSha256: data.modelsSha256, sqlSha256: data.sqlSha256,
      prismaVersion: data.prismaVersion, independentOfApplications: true};
  } catch (error) {
    if (error.code?.startsWith?.('ADDON_PUBLISH_')) throw error;
    fail('ADDON_PUBLISH_HUB_DATABASE_BUILD_FAILED');
  } finally { await fs.rm(work, {recursive: true, force: true}); }
}
