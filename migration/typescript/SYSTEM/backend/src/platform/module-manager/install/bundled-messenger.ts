import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const MESSENGER_KEY = "addon.messenger";
const SETTING_KEY = "modules.bundled-messenger.v1";

type ProvisionDependencies = {
  active: boolean;
  findManifest: (key: string) => Promise<any>;
  findInstalled: (key: string) => Promise<any>;
  readState: () => Promise<any>;
  writeState: (value: { state: string }) => Promise<unknown>;
  install: (key: string) => Promise<any>;
  activate: (key: string) => Promise<any>;
};

export async function provisionMessenger(deps: ProvisionDependencies) {
  if (!deps.active) return { status: "inactive-core" };
  const manifest = await deps.findManifest(MESSENGER_KEY);
  if (!manifest || manifest.kind !== "addon" || manifest.installation?.autoInstall !== true) {
    return { status: "not-bundled" };
  }
  const [state, installed] = await Promise.all([deps.readState(), deps.findInstalled(MESSENGER_KEY)]);
  if (state?.state === "complete") return { status: "already-provisioned" };
  // Preserve administrator choices. Pending belongs to an interrupted first install.
  if (installed && state?.state !== "pending") {
    await deps.writeState({ state: "complete" });
    return { status: "existing-installation" };
  }
  await deps.writeState({ state: "pending" });
  if (!installed?.installed) {
    const result = await deps.install(MESSENGER_KEY);
    if (!result?.ok) throw new Error("BUNDLED_MESSENGER_INSTALL_FAILED");
  }
  if (!installed?.enabled) {
    const result = await deps.activate(MESSENGER_KEY);
    if (!result?.ok) throw new Error("BUNDLED_MESSENGER_ACTIVATION_FAILED");
  }
  await deps.writeState({ state: "complete" });
  return { status: "installed" };
}

export async function stageBundledMessenger(sourceRoot: string, systemRoot: string) {
  const source = path.join(sourceRoot, "messenger");
  const sourceState = await fs.lstat(source).catch(error => { if (error.code === "ENOENT") return null; throw error; });
  if (!sourceState) return;
  if (!sourceState.isDirectory() || sourceState.isSymbolicLink()) throw new Error("BUNDLED_MESSENGER_SOURCE_INVALID");
  const destination = path.join(systemRoot, "addons", "messenger");
  const existing = await fs.lstat(destination).catch(error => { if (error.code === "ENOENT") return null; throw error; });
  if (existing) {
    if (!existing.isDirectory() || existing.isSymbolicLink()) throw new Error("BUNDLED_MESSENGER_TARGET_INVALID");
    return;
  }
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const parent = await fs.lstat(path.dirname(destination));
  if (parent.isSymbolicLink()) throw new Error("BUNDLED_MESSENGER_TARGET_INVALID");
  const staged = path.join(path.dirname(destination), ".bonni-messenger-" + randomUUID());
  try {
    await fs.cp(source, staged, { recursive: true, errorOnExist: true, force: false,
      filter: async entry => {
        if ((await fs.lstat(entry)).isSymbolicLink()) throw new Error("BUNDLED_MESSENGER_SYMLINK_DENIED");
        return true;
      },
    });
    await fs.rename(staged, destination);
  } finally {
    await fs.rm(staged, { recursive: true, force: true });
  }
}

export async function provisionBundledMessenger() {
  const { getSystemRuntimeConfig } = await import("../../../system/runtime/runtime.config.js");
  const runtime = getSystemRuntimeConfig();
  if (runtime.slotRole !== "active" || runtime.updateProbeMode) return;
  const { resolveBonniProjectRoot } = await import("../project-root.js");
  const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
  await stageBundledMessenger(path.join(backendRoot, "bundled-modules"), resolveBonniProjectRoot());
  const { prisma } = await import("../../../core/database/prisma.js");
  const { findModuleManifest } = await import("../manifests/index.js");
  const { findInstalledModule } = await import("../registry/index.js");
  const { installModulePackage, activateModulePackage } = await import("./index.js");
  await provisionMessenger({
    active: true,
    findManifest: findModuleManifest,
    findInstalled: findInstalledModule,
    readState: async () => (await prisma.systemSetting.findUnique({ where: { key: SETTING_KEY } }))?.value,
    writeState: async value => prisma.systemSetting.upsert({
      where: { key: SETTING_KEY }, create: { key: SETTING_KEY, value }, update: { value },
    }),
    install: installModulePackage,
    activate: activateModulePackage,
  });
}
