import { createHash } from "node:crypto";
import { CORE_X_VERSION, CORE_X_REVIEWED_PROFILE_BASE } from "@bonni/core-contracts";
import { HUB_INVENTORY_VERSION } from "../../../core/hub/hub-inventory-contract.js";
import { HUB_PRODUCTS_VERSION } from "../../../core/hub/hub-products-contract.js";

// Keep the interface generation independent of the Core build number. Type-only
// references catch accidental renames without starting any runtime services.
export const MODULE_RUNTIME_V2 = "bonni.feature-module-runtime/v2";
export const CORE_PORTS = Object.freeze({
  database: "scoped-v1",
  requestIdentity: "bonni.request-identity/v1" satisfies typeof import("../../auth/request-identity/module-request-identity-runtime.js").MODULE_REQUEST_IDENTITY_CONTRACT_VERSION,
  terminalAccounts: "bonni.terminal-accounts/v2" satisfies typeof import("../../auth/terminal-accounts/terminal-account-declaration.js").MODULE_TERMINAL_ACCOUNT_CONTRACT_VERSION,
  files: "bonni.files/v1" satisfies import("../../../core/files/module-files-runtime.js").ModuleFilesPort["contractVersion"],
  media: "bonni.media/v1" satisfies typeof import("../../../core/media/module-media-runtime.js").MODULE_MEDIA_CONTRACT_VERSION,
  members: "bonni.members/v1" satisfies typeof import("../../auth/members/module-members-runtime.js").MODULE_MEMBERS_CONTRACT_VERSION,
  instanceIdentity: "bonni.instance-identity/v1",
  moduleSettings: "bonni.module-settings/v1" satisfies typeof import("../../../core/module-settings/module-settings-runtime.js").MODULE_SETTINGS_CONTRACT_VERSION,
  archive: "bonni.archive/v1" satisfies typeof import("../../../core/archive/module-archive-runtime.js").MODULE_ARCHIVE_CONTRACT_VERSION,
  domainMessages: "bonni.domain-messages/v1" satisfies typeof import("../../../core/domain-messages/domain-message-runtime.js").DOMAIN_MESSAGE_CONTRACT_VERSION,
  nfc: "bonni.nfc/v1" satisfies typeof import("../../security/nfc/module-runtime.js").MODULE_NFC_CONTRACT_VERSION,
  twoFactor: "bonni.two-factor/v1" satisfies typeof import("../../security/two-factor/module-two-factor-runtime.js").MODULE_TWO_FACTOR_CONTRACT_VERSION,
  protectedPeople: "bonni.protected-people/v1" satisfies typeof import("../../../core/protected-people/protected-people-runtime.js").PROTECTED_PEOPLE_CONTRACT_VERSION,
  protectedOrganization: "bonni.protected-organization/v1" satisfies typeof import("../../../core/protected-organization/protected-organization-runtime.js").PROTECTED_ORGANIZATION_CONTRACT_VERSION,
  privateData: "bonni.private-data/v1" satisfies typeof import("../../security/crypto/module-private-data-runtime.js").MODULE_PRIVATE_DATA_CONTRACT_VERSION,
} as const);

const hubPorts = { hubProducts: HUB_PRODUCTS_VERSION, hubInventory: HUB_INVENTORY_VERSION, hubTree: "hub.tree/v1" };

export function checkCoreInterfaces(source: Record<string, any>): string[] {
  const issues: string[] = [];
  const metadata = source.metadata;
  const contract = metadata?.runtimeContract;
  if (contract !== undefined) {
    if (contract?.schemaVersion !== MODULE_RUNTIME_V2) {
      issues.push("Die benötigte Version der Modullaufzeit wird nicht unterstützt.");
    }
    const ports = contract?.ports;
    if (!ports || typeof ports !== "object" || Array.isArray(ports)) {
      issues.push("Die benötigten Core-Schnittstellen sind nicht prüfbar.");
    } else {
      for (const [port, version] of Object.entries(ports)) {
        if (!Object.hasOwn(CORE_PORTS, port) || CORE_PORTS[port as keyof typeof CORE_PORTS] !== version) {
          issues.push(`Schnittstelle ${port} in Version ${String(version)} ist nicht verfügbar.`);
        } else if (port !== "database" && !source.dependsOn?.includes("core." + String(version).slice(6).split("/")[0])) {
          issues.push(`Die Freigabe für die Schnittstelle ${port} fehlt in dependsOn.`);
        }
      }
    }
  }
  for (const [field, supported] of Object.entries(hubPorts)) {
    const required = metadata?.[field]?.contractVersion;
    if (required !== undefined && required !== supported) {
      issues.push(`Für ${field} wird ${required} benötigt, verfügbar ist ${supported}.`);
    }
  }
  return issues;
}

// Older x packages recorded the exact build they shipped with. Only the
// reviewed declarations below may use the matching service profile. Neither
// a package key alone nor an arbitrary same-min/max pin is sufficient. This
// is a contract selector, never a substitute for checking package signatures.
function contractId(source: Record<string, any>) {
  const { key, kind, version, backend, dependsOn, provides, permissions, metadata } = source;
  const declaration = { key, kind, version, backend, dependsOn, provides, permissions, metadata };
  const canonical = JSON.stringify(declaration, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return createHash("sha256").update(canonical).digest("hex");
}

export function reviewedCoreProfile(
  source: Record<string, any>, target: string, minimum: string | null, maximum: string | null,
): string | null {
  const build = /^0\.1\.22-x-DEV\.?(\d+)$/i.exec(target);
  // This production release runs the unchanged DEV64 consumer references.
  // Future releases need their own acceptance; no general version-pin escape.
  const production124 = target === "0.1.24";
  if ((!production124 && (!build || BigInt(build[1]) < 63n)) || !minimum ||
      minimum !== source.compatibility?.minimumCoreVersion ||
      maximum !== (source.compatibility?.maximumCoreVersion ?? null)) return null;
  if (production124 && source.key === "app.stueberlapp" && minimum === "0.1.22-x-DEV58"
      && maximum === "0.1.23" && [
        "862a8e5c0a08d1384d8917da08f999916990eb73fe4485b9fdcc713fd527fcbe",
        "99faf1c44c10d3985917f1c0c59ed8f6f9430cff9d7af01f653b667213d384ca",
      ].includes(contractId(source))) return "Core x DEV64 interfaces";
  if (source.key === "app.worksapp" && minimum === maximum && minimum === "0.1.22-x-DEV38"
      && contractId(source) === "59bf9e0fc9a8014d0811fb004240136e85e4af72f4c060afdc542fc46c2e3b55") {
    return "Core x DEV38";
  }
  if (source.key === "addon.bonni-network" &&
      contractId(source) === "5041ba5ca462edf3d2d6c04579347fe8fe2b4c4ecd69d80a63f9c40a18f04ca8") {
    if (minimum === "0.1.22" && !maximum) return "Core x 0.1.22";
    if (minimum === maximum && /^0\.1\.22-x-DEV(28|29|30|31|33|34|35|36|37|38|40)$/.test(minimum))
      return "Core x " + minimum.slice("0.1.22-x-".length);
  }
  if (source.key === "app.ressortapp" && minimum === "0.1.22" && maximum === "0.1.23"
      && contractId(source) === "122b56da23d63c699931c8c67574ac7e814b5a8a1db62a6a7b77612203f8f8f1") {
    return "Core x 0.1.22";
  }
  return null;
}

// The published selector above remains unchanged. Only the exact compiled
// current build can reuse the same reviewed declarations and ranges; an
// arbitrary requested future version cannot gain this profile.
export function reviewedCurrentBuildCoreProfile(
  source: Record<string, any>, target: string, minimum: string | null, maximum: string | null,
): string | null {
  const previous = reviewedCoreProfile(source, target, minimum, maximum);
  if (previous) return previous;
  if (target !== CORE_X_VERSION || CORE_X_REVIEWED_PROFILE_BASE !== "0.1.24") return null;
  return reviewedCoreProfile(source, CORE_X_REVIEWED_PROFILE_BASE, minimum, maximum);
}
