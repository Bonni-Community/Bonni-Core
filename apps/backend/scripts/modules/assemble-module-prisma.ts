import { fileURLToPath } from "node:url";

import { rebuildModulePrisma } from "../../src/platform/module-manager/install/prisma-assembly.service.js";
import {
  listModuleManifests,
  validateModuleManifest,
} from "../../src/platform/module-manager/manifests/manifest.service.js";

const manifests = await listModuleManifests({ strict: true });
const relevantManifests = manifests.filter((manifest) => (
  manifest.kind === "app" || Boolean(manifest.prisma?.source)
));

for (const manifest of relevantManifests) {
  const validation = validateModuleManifest(manifest);
  if (!validation.ok) {
    throw new Error(
      `MODULE_MANIFEST_VALIDATION_FAILED:${manifest.key}:${validation.errors.join("|")}`,
    );
  }
}

const backendRoot = fileURLToPath(new URL("../../", import.meta.url));
const results = await rebuildModulePrisma(backendRoot, relevantManifests);
let assembledFiles = 0;
for (const result of results) {
  assembledFiles += result.files;
  console.info(`[prisma-assembly] ${result.key}: ${result.files} Prisma-Datei(en) -> ${result.target}`);
}

console.info(
  `[prisma-assembly] ${results.length} Modul(e), ${assembledFiles} Prisma-Datei(en) assembliert.`,
);
