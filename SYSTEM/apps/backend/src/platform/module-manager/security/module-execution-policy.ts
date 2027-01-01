import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createPublicKey, randomUUID, verify, type KeyObject } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import type { InstalledModuleSummary, ModuleManifestSummary } from '../types.js';
import { isModulePackageRelativePath } from '../module-entry-containment.js';
import { parseStaticTypeScriptManifest } from '../manifests/static-manifest-parser.js';
import { loadModuleRpcContract } from '../manifests/module-rpc-contract.js';
import { resolveBonniProjectRoot } from '../project-root.js';
import { externalAddonDeclarationSchema, moduleApiNamespace } from '../external-runtime/contracts.js';
import { getRuntimeStateRoot } from '../../../system/boot/run-system/run-system.paths.js';
import { CORE_INTEGRITY_FILE, coreIntegritySignatureBytes, ownCoreRoot, verifyCoreIntegritySync,
  type CoreIntegrityPayload } from '../../../system/integrity/core-integrity.js';
import { CORE_INTEGRITY_TRUSTED_KEYS } from '../../../system/integrity/core-integrity-trust.js';

export const MODULE_EXECUTION_POLICY_FILE = 'apps/MODULE-EXECUTION-POLICY.json';
const TRUST_FILE = 'apps/APP-INSTALL-TRUST.json';
const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
function deny(code: string): never { throw Object.assign(new Error(code), { code, statusCode: 503 }); }
const reference = z.string().regex(/^(?:app|addon|plugin|bridge)\.[a-z0-9][a-z0-9.-]*$/);
const relative = z.string().refine(isModulePackageRelativePath);
const fileSchema = z.object({ path: relative, sizeBytes: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const execution = z.enum(['first-party', 'external-isolated']);
export const moduleExecutionPolicySchema = z.object({
  schemaVersion: z.literal('bonni.module-execution-policy/v1'),
  firstPartySignerBindings: z.array(z.object({ moduleKey: reference, releaseKeyId: z.string().min(1), moduleKeyId: z.string().min(1),
    scope: z.string().regex(/^(?:APP|ADDON):[A-Z][A-Z0-9._-]{1,63}$/) }).strict()).max(256),
  approvedBundlePins: z.array(z.object({ moduleKey: reference, version: z.string().min(1), sourcePath: relative,
    backendEntry: relative.nullable(), treeSha256: z.string().regex(/^[a-f0-9]{64}$/), files: z.array(fileSchema).min(1).max(10000),
    execution: execution.default('first-party') }).strict()).max(256),
}).strict();
export type VerifiedModuleFile = z.output<typeof fileSchema>;
export type ModuleExecutionAuthorization = Readonly<{
  execution: z.output<typeof execution>; packageRoot: string; treeSha256: string;
  files: readonly Readonly<VerifiedModuleFile>[]; moduleKey: string; version: string; backendEntry: string | null;
}>;
const verifiedExecutionBindings = new WeakMap<object, Readonly<{ coreRoot: string; sourcePath: string }>>();
/** Host-only evidence; JSON and manifest fields cannot mint this binding. */
export function getVerifiedModuleExecutionBinding(authorization: ModuleExecutionAuthorization) {
  const binding = authorization && typeof authorization === 'object' ? verifiedExecutionBindings.get(authorization) : undefined;
  if (!binding) deny('MODULE_EXECUTION_AUTHORIZATION_REQUIRED');
  return binding;
}
type ResolvedEntry = { installPath: string; backendEntry: string; entryPath: string };
type PackageEnvelope = { signed: { directory: string; version: string; treeSha256: string; files: VerifiedModuleFile[]; [key: string]: unknown };
  signatures: { keyId: string; scope: string; signature: string }[] };
type CheckedPackage = { appRoot: string; packageManifest: unknown; moduleKey?: string; moduleKind?: string; manifest?: unknown };
type PackageHelpers = {
  readFile(file: string, limit?: number): Promise<Buffer>; plainDirectory(directory: string): Promise<string>;
  inventory(root: string): Promise<{ treeSha256: string; files: VerifiedModuleFile[] }>;
  canonical(value: unknown): string; parseAppTrust(value: Buffer): Map<string, unknown>;
  verifyInstalledApp(options: { packageManifest: unknown; appRoot: string; trustedKeys: Map<string, unknown>; coreVersion: string }): Promise<{
    packageManifest: PackageEnvelope; moduleKey: string; moduleKind: string; manifest: PackageEnvelope['signed']; appRoot: string;
  }>;
};
const provenanceSchema = z.object({ schemaVersion: z.literal('bonni.module-install-provenance/v1'), moduleKey: reference,
  version: z.string().min(1), sourcePath: relative, backendEntry: relative.nullable(),
  archiveSha256: z.string().regex(/^[a-f0-9]{64}$/), packageManifest: z.unknown() }).strict();
type Provenance = z.output<typeof provenanceSchema>;
type Stage = { active: boolean; authority: object; proof: Provenance; roots: ReadonlySet<string> };
const stages = new AsyncLocalStorage<Stage>();
const issuedStages = new WeakSet<Stage>();
export type ModuleInstallationTransaction = Readonly<{
  run<T>(work: () => Promise<T>): Promise<T>; commit(): Promise<void>; rollback(): Promise<void>;
}>;

function externalContract(manifest: ModuleManifestSummary): void {
  if (manifest.metadata?.database?.mode !== 'none' || manifest.prisma || manifest.provides?.length)
    deny('EXTERNAL_ADDON_DIRECT_CAPABILITY_DENIED');
  try { moduleApiNamespace(manifest.key); } catch { deny('EXTERNAL_ADDON_CONTRACT_REQUIRED'); }
  const parsed = externalAddonDeclarationSchema.safeParse(manifest.metadata?.externalRuntime);
  if (!parsed.success) deny('EXTERNAL_ADDON_CONTRACT_REQUIRED');
  if (parsed.data.capabilities.length) deny('EXTERNAL_ADDON_CAPABILITY_UNAVAILABLE');
}
function result(kind: z.output<typeof execution>, manifest: ModuleManifestSummary, packageRoot: string,
  tree: { treeSha256: string; files: VerifiedModuleFile[] }, binding: { coreRoot: string; sourcePath: string }): ModuleExecutionAuthorization {
  if (kind === 'external-isolated') externalContract(manifest);
  const authorization = Object.freeze({ execution: kind, packageRoot, treeSha256: tree.treeSha256,
    files: Object.freeze(tree.files.map(file => Object.freeze({ ...file }))), moduleKey: manifest.key,
    version: manifest.version, backendEntry: manifest.backend?.entry ?? null });
  verifiedExecutionBindings.set(authorization, Object.freeze({ ...binding }));
  return authorization;
}

/** Explicit key injection is for offline tooling/tests, like the Core verifier.
 * Production calls below always use compiled trust; disk/ENV cannot enroll it. */
export async function createModuleExecutionAuthority(options: { root: string; moduleRoot?: string; stateRoot: string;
  trustedCoreKeys?: Readonly<Record<string, string | Buffer | KeyObject>> }) {
  const root = path.resolve(options.root), moduleRoot = path.resolve(options.moduleRoot ?? options.root), stateRoot = path.resolve(options.stateRoot);
  const authorityIdentity = Object.freeze({});
  const trustedCoreKeys = options.trustedCoreKeys ?? CORE_INTEGRITY_TRUSTED_KEYS;
  const core = verifyCoreIntegritySync(root, { trustedKeys: trustedCoreKeys });
  const helpers = await import(pathToFileURL(path.join(root, 'apps/backend/scripts/apps/app-package.mjs')).href) as PackageHelpers;
  // Authenticate the particular policy/trust bytes, not a mutable path selected
  // by a module. Full boot verification above also authenticates the helper.
  const signedCore = JSON.parse((await helpers.readFile(path.join(root, CORE_INTEGRITY_FILE), 32 * 1024 * 1024)).toString()) as
    { payload: CoreIntegrityPayload; keyId: string; signature: string };
  const key = trustedCoreKeys[signedCore.keyId];
  if (!key || !verify(null, coreIntegritySignatureBytes(signedCore.payload), typeof key === 'string' || Buffer.isBuffer(key) ? createPublicKey(key) : key, Buffer.from(signedCore.signature, 'base64')))
    deny('MODULE_EXECUTION_POLICY_UNTRUSTED');
  const expected = new Map(signedCore.payload.files.filter(file => file.type === 'file').map(file => [file.path, file.sha256]));
  async function protectedBytes(relativePath: string) {
    const bytes = await helpers.readFile(path.join(root, relativePath), 32 * 1024 * 1024);
    if (!expected.has(relativePath) || digest(bytes) !== expected.get(relativePath)) deny('MODULE_EXECUTION_POLICY_CHANGED');
    return bytes;
  }
  const policy = moduleExecutionPolicySchema.parse(JSON.parse((await protectedBytes(MODULE_EXECUTION_POLICY_FILE)).toString()));
  const trustedKeys = helpers.parseAppTrust(await protectedBytes(TRUST_FILE));
  const assertCurrentPolicy = async () => { await protectedBytes(MODULE_EXECUTION_POLICY_FILE); await protectedBytes(TRUST_FILE); };
  const recordPath = (key: string) => {
    if (!reference.safeParse(key).success) deny('MODULE_PROVENANCE_IDENTITY_INVALID');
    return path.join(stateRoot, 'module-provenance', key + '.json');
  };
  async function readRecord(key: string): Promise<Provenance | null> {
    try { return provenanceSchema.parse(JSON.parse((await helpers.readFile(recordPath(key), 32 * 1024 * 1024)).toString())); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  }
  async function atomicRecord(filename: string, bytes: Buffer) {
    await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
    await helpers.plainDirectory(path.dirname(filename));
    const temporary = path.join(path.dirname(filename), '.bonni-' + randomUUID() + '.tmp');
    try { await fs.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 }); await fs.rename(temporary, filename); }
    finally { await fs.rm(temporary, { force: true }); }
  }
  async function readManifest(packageRoot: string): Promise<ModuleManifestSummary> {
    for (const name of ['module.manifest.json', 'app.manifest.json', 'addon.manifest.json', 'plugin.manifest.json', 'bridge.manifest.json', 'manifest.json', 'manifest.ts']) {
      try {
        const text = (await helpers.readFile(path.join(packageRoot, name), 256 * 1024)).toString();
        const raw = (name.endsWith('.json') ? JSON.parse(text) : parseStaticTypeScriptManifest(text)) as ModuleManifestSummary;
        const kind = String(raw.kind).replace('add-on', 'addon').replace('plug-in', 'plugin') as ModuleManifestSummary['kind'];
        let frontend = raw.frontend, prisma = raw.prisma, metadata = raw.metadata;
        if (typeof frontend?.rpcContract === 'string') {
          const contractPath = frontend.rpcContract.trim();
          frontend = { ...frontend, rpcContractPath: contractPath,
            rpcContract: await loadModuleRpcContract({ packageRoot, contractPath, moduleId: raw.key }) };
        }
        if (prisma?.source && !prisma.assembled) {
          const suffix = raw.key.slice(kind.length + 1), parts = suffix.split('.');
          if (parts.every(part => /^[a-z0-9][a-z0-9-]{0,99}$/.test(part)))
            prisma = { ...prisma, assembled: `backend/prisma/domains/assembled/${kind === 'addon' ? 'add-on' : kind === 'plugin' ? 'plug-in' : kind}/${parts.join('/')}` };
        }
        const database = metadata?.database;
        if (raw.key === 'plugin.privacyidea' && database?.mode === 'scoped-v1' && String(database.domain) === 'core'
          && database.delegates.length === 1 && database.delegates[0] === 'twoFactorPluginStorageUnavailable')
          metadata = { ...metadata, database: { mode: 'none' } };
        return { ...raw, kind, name: raw.name || raw.key, ...(frontend ? { frontend } : {}), ...(prisma ? { prisma } : {}), ...(metadata ? { metadata } : {}) };
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    return deny('MODULE_PROVENANCE_MANIFEST_REQUIRED');
  }
  async function bindManifest(manifest: ModuleManifestSummary, packageRoot: string) {
    const actual = await readManifest(packageRoot);
    const fields = ['key', 'kind', 'name', 'version', 'description', 'backend', 'frontend', 'prisma', 'provides', 'dependsOn',
      'permissions', 'navigation', 'compatibility', 'installation', 'legal', 'metadata'] as const;
    if (fields.some(field => helpers.canonical(actual[field] ?? null) !== helpers.canonical(manifest[field] ?? null)))
      deny('MODULE_PROVENANCE_MANIFEST_CHANGED');
  }
  async function signedAuthorization(proof: Provenance, manifest: ModuleManifestSummary, packageRoot: string) {
    const checked = await helpers.verifyInstalledApp({ packageManifest: proof.packageManifest, appRoot: packageRoot, trustedKeys, coreVersion: core.version });
    const canonicalSource = (checked.moduleKind === 'addon' ? 'addons/' : 'app/') + checked.manifest.directory;
    if (checked.moduleKey !== manifest.key || checked.manifest.version !== manifest.version || proof.moduleKey !== manifest.key
      || proof.version !== manifest.version || proof.sourcePath !== canonicalSource || proof.backendEntry !== (manifest.backend?.entry ?? null))
      deny('MODULE_PROVENANCE_BINDING_INVALID');
    await bindManifest(manifest, packageRoot);
    const firstParty = policy.firstPartySignerBindings.some(binding => binding.moduleKey === checked.moduleKey
      && checked.packageManifest.signatures.some(signer => signer.scope === 'RELEASE' && signer.keyId === binding.releaseKeyId)
      && checked.packageManifest.signatures.some(signer => signer.scope === binding.scope && signer.keyId === binding.moduleKeyId));
    return result(firstParty ? 'first-party' : 'external-isolated', manifest, packageRoot,
      { treeSha256: checked.manifest.treeSha256, files: checked.manifest.files }, { coreRoot: root, sourcePath: proof.sourcePath });
  }
  async function authorizeInstallation(manifest: ModuleManifestSummary): Promise<ModuleExecutionAuthorization> {
    await assertCurrentPolicy();
    if (!manifest || !isModulePackageRelativePath(manifest.sourcePath)) deny('MODULE_PROVENANCE_REQUIRED');
    const packageRoot = path.resolve(moduleRoot, manifest.sourcePath);
    await helpers.plainDirectory(packageRoot);
    const pins = policy.approvedBundlePins.filter(pin => pin.moduleKey === manifest.key && pin.version === manifest.version
      && pin.sourcePath === manifest.sourcePath && pin.backendEntry === (manifest.backend?.entry ?? null));
    if (pins.length) {
      await bindManifest(manifest, packageRoot);
      const live = await helpers.inventory(packageRoot);
      const pin = pins.find(candidate => candidate.treeSha256 === live.treeSha256 && helpers.canonical(candidate.files) === helpers.canonical(live.files));
      if (!pin) deny('MODULE_PROVENANCE_PAYLOAD_CHANGED');
      return result(pin.execution, manifest, packageRoot, live, { coreRoot: root, sourcePath: manifest.sourcePath });
    }
    const stage = stages.getStore();
    if (stage?.active && stage.authority === authorityIdentity && issuedStages.has(stage) && stage.proof.moduleKey === manifest.key && stage.roots.has(packageRoot))
      return signedAuthorization(stage.proof, manifest, packageRoot);
    const proof = await readRecord(manifest.key);
    if (!proof) deny('MODULE_PROVENANCE_REQUIRED');
    if (proof.sourcePath !== manifest.sourcePath) deny('MODULE_PROVENANCE_BINDING_INVALID');
    return signedAuthorization(proof, manifest, packageRoot);
  }
  async function authorizeExecution(module: Pick<InstalledModuleSummary, 'key' | 'version'>, manifest: ModuleManifestSummary | null, resolved: ResolvedEntry) {
    if (!manifest || module.key !== manifest.key || module.version !== manifest.version
      || resolved.installPath !== manifest.sourcePath || resolved.backendEntry !== manifest.backend?.entry
      || path.resolve(moduleRoot, resolved.installPath, resolved.backendEntry) !== resolved.entryPath) deny('MODULE_PROVENANCE_BINDING_INVALID');
    return authorizeInstallation(manifest);
  }
  async function authorizeStagedInstallation(checked: CheckedPackage): Promise<ModuleExecutionAuthorization> {
    await assertCurrentPolicy();
    const stage = stages.getStore(), packageRoot = path.resolve(checked.appRoot);
    if (!stage?.active || stage.authority !== authorityIdentity || !issuedStages.has(stage) || !stage.roots.has(packageRoot)
      || (checked.moduleKey !== undefined && checked.moduleKey !== stage.proof.moduleKey)) deny('MODULE_INSTALLATION_CONTEXT_REQUIRED');
    return signedAuthorization(stage.proof, await readManifest(packageRoot), packageRoot);
  }
  async function prepareInstallation(checked: CheckedPackage, input: { destination: string; archiveSha256: string }): Promise<ModuleInstallationTransaction> {
    await assertCurrentPolicy();
    if (!/^[a-f0-9]{64}$/.test(input.archiveSha256)) deny('MODULE_PROVENANCE_BINDING_INVALID');
    const authenticated = await helpers.verifyInstalledApp({ packageManifest: checked.packageManifest, appRoot: checked.appRoot, trustedKeys, coreVersion: core.version });
    if (checked.moduleKey !== undefined && checked.moduleKey !== authenticated.moduleKey) deny('MODULE_PROVENANCE_BINDING_INVALID');
    const manifest = await readManifest(checked.appRoot);
    const sourcePath = (authenticated.moduleKind === 'addon' ? 'addons/' : 'app/') + authenticated.manifest.directory;
    const destination = path.resolve(input.destination);
    if (destination !== path.join(moduleRoot, sourcePath)) deny('MODULE_PROVENANCE_BINDING_INVALID');
    const proof: Provenance = { schemaVersion: 'bonni.module-install-provenance/v1', moduleKey: authenticated.moduleKey,
      version: authenticated.manifest.version, sourcePath, backendEntry: manifest.backend?.entry ?? null,
      archiveSha256: input.archiveSha256, packageManifest: authenticated.packageManifest };
    // Classification happens before preflight, schema preparation or import.
    await signedAuthorization(proof, manifest, checked.appRoot);
    const stage: Stage = { active: true, authority: authorityIdentity, proof, roots: new Set([path.resolve(checked.appRoot), destination]) };
    issuedStages.add(stage);
    const filename = recordPath(proof.moduleKey);
    let previous: Buffer | null;
    try { previous = await helpers.readFile(filename, 32 * 1024 * 1024); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; previous = null; }
    let committed = false;
    return Object.freeze({
      async run<T>(work: () => Promise<T>) {
        if (!stage.active || !issuedStages.has(stage)) return deny('MODULE_INSTALLATION_CONTEXT_REVOKED');
        return stages.run(stage, work);
      },
      async commit() {
        if (!stage.active || committed) deny('MODULE_INSTALLATION_CONTEXT_REVOKED');
        await assertCurrentPolicy();
        await signedAuthorization(proof, await readManifest(destination), destination);
        await atomicRecord(filename, Buffer.from(JSON.stringify(proof) + '\n'));
        committed = true; stage.active = false; issuedStages.delete(stage);
      },
      async rollback() {
        stage.active = false; issuedStages.delete(stage);
        if (committed) {
          if (previous) await atomicRecord(filename, previous);
          else await fs.rm(filename, { force: true });
          committed = false;
        }
      },
    });
  }
  return Object.freeze({ authorizeInstallation, authorizeExecution, authorizeStagedInstallation, prepareInstallation });
}

const authorities = new Map<string, Promise<Awaited<ReturnType<typeof createModuleExecutionAuthority>>>>();
function productionAuthority(root: string) {
  if (path.resolve(root) !== resolveBonniProjectRoot()) deny('MODULE_EXECUTION_MODULE_ROOT_INVALID');
  const stateRoot = getRuntimeStateRoot(), coreRoot = ownCoreRoot(), key = coreRoot + '\0' + root + '\0' + stateRoot;
  let authority = authorities.get(key);
  if (!authority) {
    authority = createModuleExecutionAuthority({ root: coreRoot, moduleRoot: root, stateRoot }); authorities.set(key, authority);
    void authority.catch(() => { if (authorities.get(key) === authority) authorities.delete(key); });
  }
  return authority;
}
export async function authorizeModuleInstallation(manifest: ModuleManifestSummary, root = resolveBonniProjectRoot()) {
  return (await productionAuthority(root)).authorizeInstallation(manifest);
}
export async function authorizeModuleExecution(module: Pick<InstalledModuleSummary, 'key' | 'version'>, manifest: ModuleManifestSummary | null,
  resolvedEntry: ResolvedEntry, root = resolveBonniProjectRoot()) {
  return (await productionAuthority(root)).authorizeExecution(module, manifest, resolvedEntry);
}
export async function prepareModuleInstallationProvenance(checked: CheckedPackage, input: { destination: string; archiveSha256: string }) {
  return (await productionAuthority(resolveBonniProjectRoot())).prepareInstallation(checked, input);
}
export async function authorizeModuleStagedInstallation(checked: CheckedPackage) {
  return (await productionAuthority(resolveBonniProjectRoot())).authorizeStagedInstallation(checked);
}
