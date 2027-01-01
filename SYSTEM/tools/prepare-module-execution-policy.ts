/** Offline review preparation only.
 *
 * Every package and proposed execution class must be named explicitly. This
 * tool creates a NEW .candidate.json; it does not edit the running policy,
 * enroll trust, sign a release, install a package or load package code. A pin
 * becomes authoritative only after independent review and the existing signed
 * Core release process. Existing production pins remain unchanged.
 *
 * node --import tsx tools/prepare-module-execution-policy.ts \
 *   --module-root /review/SYSTEM --base-policy /review/Core/apps/MODULE-EXECUTION-POLICY.json \
 *   --output /review/proposed.candidate.json --package first-party:addons/hub
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isModulePackageRelativePath } from '../apps/backend/src/platform/module-manager/module-entry-containment.ts';
import { isValidModuleVersion } from '../apps/backend/dist/platform/module-manager/compatibility/module-version.js';
import { parseStaticTypeScriptManifest } from '../apps/backend/dist/platform/module-manager/manifests/static-manifest-parser.js';
import { loadModuleRpcContract } from '../apps/backend/dist/platform/module-manager/manifests/module-rpc-contract.js';
import { externalAddonDeclarationSchema, moduleApiNamespace } from '../apps/backend/src/platform/module-manager/external-runtime/contracts.ts';
import { moduleExecutionPolicySchema, type VerifiedModuleFile } from '../apps/backend/dist/platform/module-manager/security/module-execution-policy.js';

const helpers = await import(new URL('../apps/backend/scripts/apps/app-package.mjs', import.meta.url).href) as {
  readFile(file: string, limit?: number): Promise<Buffer>; plainDirectory(directory: string): Promise<string>;
  inventory(root: string): Promise<{ treeSha256: string; files: VerifiedModuleFile[] }>;
  canonical(value: unknown): string; sha256(bytes: Buffer | string): string;
};
const MANIFESTS = ['module.manifest.json', 'app.manifest.json', 'addon.manifest.json', 'plugin.manifest.json', 'bridge.manifest.json', 'manifest.json', 'manifest.ts'];
export type ModulePinProposal = Readonly<{ sourcePath: string; execution: 'first-party' | 'external-isolated' }>;
export type ModulePolicyPreparation = Readonly<{ moduleRoot: string; packages: readonly ModulePinProposal[]; basePolicyFile: string; outputFile: string }>;
function fail(code: string): never { throw Object.assign(new Error(code), { code }); }
function record(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function absolute(value: string) {
  if (!value || value.includes('\0') || !path.isAbsolute(value)) fail('MODULE_PIN_ABSOLUTE_PATH_REQUIRED');
  return path.resolve(value);
}
function relative(value: string) {
  if (!isModulePackageRelativePath(value) || value !== value.trim()) fail('MODULE_PIN_PACKAGE_PATH_INVALID');
  return value.startsWith('./') ? value.slice(2) : value;
}
function within(parent: string, candidate: string) {
  const child = path.relative(parent, candidate);
  return child === '' || (child !== '..' && !child.startsWith('..' + path.sep) && !path.isAbsolute(child));
}
async function manifestAt(packageRoot: string) {
  for (const filename of MANIFESTS) {
      let bytes: Buffer;
      try { bytes = await helpers.readFile(path.join(packageRoot, filename), 256 * 1024); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      const raw: unknown = filename.endsWith('.json') ? JSON.parse(bytes.toString()) : parseStaticTypeScriptManifest(bytes.toString());
      if (!record(raw) || !['app', 'addon', 'plugin', 'bridge'].includes(String(raw.kind))
        || typeof raw.key !== 'string' || !/^(?:app|addon|plugin|bridge)\.[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(raw.key)
        || !raw.key.startsWith(String(raw.kind) + '.') || typeof raw.version !== 'string' || !isValidModuleVersion(raw.version)
        || typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 160 || /[\u0000-\u001f\u007f]/.test(raw.name))
        fail('MODULE_PIN_MANIFEST_INVALID');
      for (const field of ['backend', 'frontend', 'prisma', 'metadata']) if (raw[field] !== undefined && !record(raw[field])) fail('MODULE_PIN_MANIFEST_INVALID');
      const backend = raw.backend as Record<string, unknown> | undefined, frontend = raw.frontend as Record<string, unknown> | undefined;
      const prisma = raw.prisma as Record<string, unknown> | undefined;
      if (backend?.entry !== undefined && typeof backend.entry !== 'string') fail('MODULE_PIN_MANIFEST_INVALID');
      if (backend?.entry !== undefined) relative(backend.entry as string);
      // The runtime binds this manifest spelling exactly, including its
      // permitted leading './'; filesystem lookup may normalize it separately.
      const backendEntry = backend?.entry === undefined ? null : backend.entry as string;
      const packagePaths = [backendEntry, frontend?.entry, frontend?.publicRoot, prisma?.source];
      for (const declared of packagePaths) {
        if (declared === undefined || declared === null) continue;
        if (typeof declared !== 'string') fail('MODULE_PIN_MANIFEST_INVALID');
        relative(declared);
        const state = await fs.lstat(path.join(packageRoot, declared));
        if (state.isSymbolicLink() || (!state.isFile() && !state.isDirectory())) fail('MODULE_PIN_PACKAGE_UNSAFE');
      }
      if (backendEntry) {
        const state = await fs.lstat(path.join(packageRoot, backendEntry));
        if (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1) fail('MODULE_PIN_ENTRY_INVALID');
      }
      if (frontend?.rpcContract !== undefined) {
        if (typeof frontend.rpcContract !== 'string') fail('MODULE_PIN_MANIFEST_INVALID');
        await loadModuleRpcContract({ packageRoot, contractPath: relative(frontend.rpcContract), moduleId: raw.key });
      }
      return { raw, filename, bytes, moduleKey: raw.key, version: raw.version, backendEntry };
  }
  return fail('MODULE_PIN_MANIFEST_REQUIRED');
}
function validateExternal(raw: Record<string, unknown>, moduleKey: string) {
  const metadata = raw.metadata as Record<string, unknown> | undefined;
  if (!record(metadata?.database) || metadata.database.mode !== 'none' || raw.prisma !== undefined
    || (raw.provides !== undefined && (!Array.isArray(raw.provides) || raw.provides.length))) fail('MODULE_PIN_EXTERNAL_CAPABILITY_DENIED');
  try { moduleApiNamespace(moduleKey); } catch { fail('MODULE_PIN_EXTERNAL_CONTRACT_REQUIRED'); }
  const declaration = externalAddonDeclarationSchema.safeParse(metadata.externalRuntime);
  if (!declaration.success || declaration.data.capabilities.length) fail('MODULE_PIN_EXTERNAL_CONTRACT_REQUIRED');
  if (metadata.accessProfiles !== undefined) {
    if (!Array.isArray(metadata.accessProfiles) || metadata.accessProfiles.some(profile => !record(profile)
      || typeof profile.key !== 'string' || profile.permission !== `module.${moduleKey.replace('.', '-')}.${profile.key}`)) fail('MODULE_PIN_EXTERNAL_PROFILE_INVALID');
  }
}

export async function prepareModuleExecutionPolicy(input: ModulePolicyPreparation) {
  const moduleRoot = absolute(input.moduleRoot), basePolicyFile = absolute(input.basePolicyFile), outputFile = absolute(input.outputFile);
  if (!outputFile.endsWith('.candidate.json') || outputFile === basePolicyFile) fail('MODULE_PIN_CANDIDATE_PATH_REQUIRED');
  if (!Array.isArray(input.packages) || !input.packages.length || input.packages.length > 64) fail('MODULE_PIN_EXPLICIT_PACKAGES_REQUIRED');
  await helpers.plainDirectory(moduleRoot); await helpers.plainDirectory(path.dirname(basePolicyFile)); await helpers.plainDirectory(path.dirname(outputFile));
  const original = await helpers.readFile(basePolicyFile, 32 * 1024 * 1024);
  const policy = moduleExecutionPolicySchema.parse(JSON.parse(original.toString()));
  const pins = [...policy.approvedBundlePins], named = new Set<string>();
  const reviewed: Array<{ sourcePath: string; packageRoot: string; treeSha256: string; files: VerifiedModuleFile[]; moduleKey: string; version: string; execution: ModulePinProposal['execution']; backendEntry: string | null }> = [];
  for (const proposal of input.packages) {
    if (!proposal || !['first-party', 'external-isolated'].includes(proposal.execution)) fail('MODULE_PIN_EXECUTION_CLASS_REQUIRED');
    const sourcePath = relative(proposal.sourcePath), packageRoot = path.join(moduleRoot, sourcePath);
    if (named.has(sourcePath)) fail('MODULE_PIN_DUPLICATE_PACKAGE');
    named.add(sourcePath);
    if (within(packageRoot, outputFile)) fail('MODULE_PIN_CANDIDATE_INSIDE_PACKAGE');
    await helpers.plainDirectory(packageRoot);
    const manifest = await manifestAt(packageRoot);
    if (proposal.execution === 'external-isolated') validateExternal(manifest.raw, manifest.moduleKey);
    const tree = await helpers.inventory(packageRoot);
    if (tree.files.find(file => file.path === manifest.filename)?.sha256 !== helpers.sha256(manifest.bytes)) fail('MODULE_PIN_PACKAGE_CHANGED');
    const pin = { moduleKey: manifest.moduleKey, version: manifest.version, sourcePath, backendEntry: manifest.backendEntry,
      treeSha256: tree.treeSha256, files: tree.files, execution: proposal.execution };
    const conflicts = pins.filter(previous => previous.sourcePath === sourcePath || (previous.moduleKey === pin.moduleKey && previous.version === pin.version));
    if (conflicts.some(previous => helpers.canonical(previous) !== helpers.canonical(pin))) fail('MODULE_PIN_EXISTING_CONFLICT');
    if (!conflicts.length) pins.push(pin);
    reviewed.push({ ...pin, packageRoot });
  }
  // No async review/preparation step can silently replace a previously read
  // manifest or dependency before the candidate is emitted.
  for (const reviewedPackage of reviewed) {
    const current = await helpers.inventory(reviewedPackage.packageRoot);
    if (current.treeSha256 !== reviewedPackage.treeSha256 || helpers.canonical(current.files) !== helpers.canonical(reviewedPackage.files)) fail('MODULE_PIN_PACKAGE_CHANGED');
  }
  if (!(await helpers.readFile(basePolicyFile, 32 * 1024 * 1024)).equals(original)) fail('MODULE_PIN_BASE_POLICY_CHANGED');
  const candidate = moduleExecutionPolicySchema.parse({ ...policy, approvedBundlePins: pins });
  const bytes = Buffer.from(JSON.stringify(candidate, null, 2) + '\n');
  if (bytes.length > 32 * 1024 * 1024) fail('MODULE_PIN_CANDIDATE_TOO_LARGE');
  const file = await fs.open(outputFile, 'wx', 0o600);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
  return Object.freeze({ candidateFile: outputFile, sha256: helpers.sha256(bytes), reviewRequired: true,
    productionSigned: false, trustEnrolled: false,
    packages: reviewed.map(({ packageRoot: ignored, files, ...item }) => ({ ...item, fileCount: files.length })) });
}

export function parseModuleExecutionPolicyArgs(argv: readonly string[]): ModulePolicyPreparation {
  const selected: ModulePinProposal[] = [], values = new Map<string, string>();
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index], value = argv[++index];
    if (!flag || !['--module-root', '--base-policy', '--output', '--package'].includes(flag) || !value || value.startsWith('--')) fail('MODULE_PIN_ARGUMENT_INVALID');
    if (flag === '--package') {
      const split = value.indexOf(':'), execution = value.slice(0, split), sourcePath = value.slice(split + 1);
      if (split < 1 || !['first-party', 'external-isolated'].includes(execution) || !sourcePath) fail('MODULE_PIN_ARGUMENT_INVALID');
      selected.push({ execution: execution as ModulePinProposal['execution'], sourcePath });
    } else {
      if (values.has(flag)) fail('MODULE_PIN_ARGUMENT_DUPLICATE');
      values.set(flag, value);
    }
  }
  if (!values.has('--module-root') || !values.has('--base-policy') || !values.has('--output') || !selected.length) fail('MODULE_PIN_EXPLICIT_PACKAGES_REQUIRED');
  return { moduleRoot: values.get('--module-root')!, basePolicyFile: values.get('--base-policy')!, outputFile: values.get('--output')!, packages: selected };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.slice(2).includes('--help')) {
    process.stdout.write('Prepare unsigned review candidate only: --module-root ABS --base-policy ABS --output ABS.candidate.json --package first-party:addons/name (repeat explicitly).\n');
  } else {
    try { process.stdout.write(JSON.stringify(await prepareModuleExecutionPolicy(parseModuleExecutionPolicyArgs(process.argv.slice(2))), null, 2) + '\n'); }
    catch (error) { process.stderr.write(((error as { code?: string }).code || 'MODULE_PIN_PREPARATION_FAILED') + '\n'); process.exitCode = 1; }
  }
}
