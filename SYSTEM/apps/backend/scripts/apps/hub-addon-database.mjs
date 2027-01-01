import path from 'node:path';
import {readFile, sha256, fail} from './app-package.mjs';
import {loadAppClient} from './app-database.mjs';

export const HUB_DATABASE_TABLES = Object.freeze([
  'InventoryRecord', 'Mutation', 'Product', 'ProductComponent', 'StockItem', 'TreeRecord',
]);

/** Fixed Hub-only use of the existing portable database-kit format. The
 * enclosing certified add-on inventory binds every byte before this is read.
 */
export async function readHubAddonDatabase(root) {
  const data = JSON.parse(await readFile(path.join(root, 'APP-DATABASE.json')));
  if (data.schema !== 'bonni.app-database/v1' || data.appId !== 'HUB' || data.domain !== 'hub'
      || data.prismaVersion !== '6.19.3' || data.client !== 'database/client/index.js'
      || !/^[a-f0-9]{64}$/u.test(data.sqlSha256 || '') || !/^[a-f0-9]{64}$/u.test(data.modelsSha256 || '')) {
    fail('APP_DATABASE_PACKAGE_INVALID');
  }
  const sql = await readFile(path.join(root, 'database/install.sql'));
  const models = await readFile(path.join(root, 'database/models.prisma'));
  if (sha256(sql) !== data.sqlSha256 || sha256(models) !== data.modelsSha256) fail('APP_DATABASE_PACKAGE_CHANGED');
  return {...data, sql: sql.toString('utf8')};
}

export function assertHubAddonModels(models) {
  if (!Array.isArray(models) || models.length !== HUB_DATABASE_TABLES.length
      || [...models].map(model => model?.name).sort().some((name, i) => name !== HUB_DATABASE_TABLES[i])
      || models.some(model => model.dbName != null && model.dbName !== model.name
        || model.schema != null && model.schema !== 'hub')) fail('APP_DATABASE_DELEGATES_INVALID');
}

export async function loadHubAddonClient(root, data) {
  const generated = await loadAppClient(root, data);
  assertHubAddonModels(generated.Prisma.dmmf.datamodel.models);
  return generated;
}

