import type { Router } from '@bonni/core-http';
import type { ModuleManifestSummary } from '../types.js';
import { createIsolatedPackageSnapshot, type VerifiedPackageFile } from './package-snapshot.js';
import { externalAddonDeclarationSchema, externalAddonError, moduleApiNamespace } from './contracts.js';
import { createExternalAddonHost } from './host.js';
import { createExternalAddonProxy } from './proxy.js';
import { trackExternalAddonRuntime } from './runtime-registry.js';
import { publishModuleFrontendState } from './frontend-state.js';
import { assertExternalFrontendPolicy } from '../frontend/external-frontend-policy.js';
import { drainAddonSandboxRoot } from './linux-sandbox.js';

/** Foreign code cannot request a generated DB client, Prisma assembly, legacy
 * service objects or an in-process provider registration. Supported v1 ports
 * are explicitly bounded HTTP JSON/text computation in the private OS host. */
export function assertExternalAddonDeclaration(manifest: ModuleManifestSummary): void {
  moduleApiNamespace(manifest.key);
  if (manifest.metadata?.database?.mode !== 'none' || manifest.prisma || manifest.provides?.length) {
    throw externalAddonError('EXTERNAL_ADDON_DIRECT_CAPABILITY_DENIED');
  }
  const parsed = externalAddonDeclarationSchema.safeParse(manifest.metadata?.externalRuntime);
  if (!parsed.success) throw externalAddonError('EXTERNAL_ADDON_CONTRACT_REQUIRED');
  if (parsed.data.capabilities.length) throw externalAddonError('EXTERNAL_ADDON_CAPABILITY_UNAVAILABLE');
  if (manifest.frontend) assertExternalFrontendPolicy(manifest);
  for (const profile of manifest.metadata?.accessProfiles ?? []) {
    if (profile.permission !== `module.${manifest.key.replace('.', '-')}.${profile.key}`) {
      throw externalAddonError('EXTERNAL_ADDON_PROFILE_INVALID');
    }
  }
}

export async function stageIsolatedAddonRuntime(input: {
  manifest: ModuleManifestSummary; packageRoot: string; entry: string;
  files: readonly VerifiedPackageFile[]; treeSha256: string;
}): Promise<Readonly<{ router: Router; activate(): void; dispose(): Promise<void> }>> {
  assertExternalAddonDeclaration(input.manifest);
  const declaration = externalAddonDeclarationSchema.parse(input.manifest.metadata?.externalRuntime);
  const snapshot = await createIsolatedPackageSnapshot(input);
  let host: ReturnType<typeof createExternalAddonHost> | undefined, close: (() => Promise<void>) | undefined;
  let revokeFrontend: (() => void) | undefined, disposed = false;
  try {
    host = createExternalAddonHost({ moduleKey: input.manifest.key, snapshotRoot: snapshot.root, entry: snapshot.entry,
      limits: { inputBytes: 1024 * 1024, outputBytes: 1024 * 1024 } });
    const instance = host;
    close = trackExternalAddonRuntime(input.manifest.key, async () => {
      disposed = true; revokeFrontend?.(); revokeFrontend = undefined;
      // Do not remove the mounted image until process-tree termination is proven.
      await instance.dispose(); await drainAddonSandboxRoot(snapshot.root); await snapshot.dispose();
    });
    const router = createExternalAddonProxy({ moduleKey: input.manifest.key, declaration, host,
      allowedProfiles: (input.manifest.metadata?.accessProfiles ?? []).map(profile => profile.key) });
    await host.ready();
    const cleanup = close;
    return Object.freeze({ router,
      activate() {
        if (disposed || !input.manifest.sourcePath) throw externalAddonError('EXTERNAL_ADDON_INACTIVE');
        revokeFrontend = publishModuleFrontendState({ key: input.manifest.key, version: input.manifest.version,
          sourcePath: input.manifest.sourcePath, execution: 'external-isolated', snapshotRoot: snapshot.root });
      },
      dispose() { disposed = true; revokeFrontend?.(); revokeFrontend = undefined; return cleanup(); },
    });
  } catch (error) {
    if (close) await close();
    else { await host?.dispose(); await drainAddonSandboxRoot(snapshot.root); await snapshot.dispose(); }
    throw error;
  }
}
