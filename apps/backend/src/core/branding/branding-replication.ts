import {
  flushDatabaseMirror,
  getDatabaseRoutingStatus,
  getDatabaseTargetPrismaClient,
  getServerPrismaClient,
} from "../database/prisma.js";

type CommittedSettingRow = {
  id?: string;
  key: string;
  value: unknown;
  createdAt?: Date;
  updatedAt: Date;
};

function revision(value: unknown) {
  const candidate = value as { revision?: unknown } | null;
  const result = Number(candidate?.revision);
  return Number.isSafeInteger(result) && result >= 0 ? result : -1;
}

/**
 * Business rows and the replication audit use the authoritative Core journal.
 * The secondary is read only here: writing it independently would create a
 * second journal writer and block every subsequent Core mirror batch.
 */
export async function replicateCommittedBrandingRow(row: CommittedSettingRow) {
  const routing = getDatabaseRoutingStatus();
  if (routing.mode !== "both") return;
  const target = routing.primary === "normal" ? "redundant" : "normal";
  const client = getDatabaseTargetPrismaClient(target);
  function assertUnchangedRouting() {
    const current = getDatabaseRoutingStatus();
    if (current.mode !== routing.mode || current.primary !== routing.primary || current.revision !== routing.revision) {
      throw new Error("BRANDING_REPLICA_ROUTING_CHANGED");
    }
  }
  async function flushCommittedJournal() {
    assertUnchangedRouting();
    const status = await flushDatabaseMirror("core");
    assertUnchangedRouting();
    if (status.error || status.pending !== 0) throw new Error("BRANDING_REPLICA_JOURNAL_PENDING");
  }
  try {
    const committedRevision = revision(row.value);
    if (committedRevision < 0) throw new Error("BRANDING_REPLICA_REVISION_DIVERGED");
    await flushCommittedJournal();
    const verified = await client.systemSetting.findUnique({ where: { key: row.key } });
    assertUnchangedRouting();
    if (revision(verified?.value) > committedRevision) throw new Error("BRANDING_REPLICA_REVISION_DIVERGED");
    if (
      revision(verified?.value) !== committedRevision
      || JSON.stringify(verified?.value) !== JSON.stringify(row.value)
    ) throw new Error("BRANDING_REPLICA_VERIFICATION_FAILED");
    await getServerPrismaClient("core").auditLog.create({
      data: {
        category: "SYSTEM",
        event: "SYSTEM_BRANDING_REPLICATED",
        result: "SUCCESS",
        targetType: "SystemSetting",
        targetId: row.key,
        severity: "INFO",
        metadataJson: { revision: committedRevision, target },
      },
    });
    await flushCommittedJournal();
  } catch (error) {
    throw Object.assign(new Error("BRANDING_REPLICATION_FAILED"), {
      code: "BRANDING_REPLICATION_FAILED",
      statusCode: 503,
      cause: error,
    });
  }
}

/** Fail closed: every configured database must prove it no longer references the asset. */
export async function mayDeleteSupersededBrandingMedia(mediaId: string) {
  const routing = getDatabaseRoutingStatus();
  const targets = (["normal", "redundant"] as const).filter((target) => routing.configured[target]);
  try {
    for (const target of targets) {
      const row = await getDatabaseTargetPrismaClient(target).systemSetting.findUnique({
        where: { key: "system.branding" },
      });
      const value = row?.value as { logo?: { mediaId?: unknown } | null } | null;
      if (value?.logo?.mediaId === mediaId) return false;
    }
    return true;
  } catch {
    return false;
  }
}
