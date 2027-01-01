import {
  getActiveDatabaseRole, getDatabaseMirrorStatus, getDatabaseRoutingStatus,
  getDatabaseTargetPrismaClient, type DatabaseTarget,
} from "../../../../core/database/database.js";
import { getJsonEmergencyStatus } from "../../../../core/database/json-emergency-store.js";
import { getEmergencyHealth } from "../../../../platform/security/control/emergency-backend/emergency-backend-control.service.js";
import type { SystemRuntimeSlotRole } from "../../../runtime/index.js";

type Reachability = "online" | "offline" | "unknown" | "unready" | "unused";
type Routing = ReturnType<typeof getDatabaseRoutingStatus>;

// Only probe the configured peer. Its response is never a routing decision.
export async function inspectBackupBackend(role: SystemRuntimeSlotRole): Promise<Reachability> {
  if (role !== "active") return "unused";
  try {
    const health = await getEmergencyHealth();
    if (!health.reachable) return "offline";
    if (!health.identity.emergencyRole) return "unknown";
    return health.ready.ok ? "online" : "unready";
  } catch {
    return "unknown";
  }
}

// A concurrent group of open dashboards shares one read per target/revision.
// A slow pool must not hold up the whole control center or grow a queue.
const pending = new Map<DatabaseTarget, { revision: Routing["revision"]; result: Promise<Reachability> }>();
async function inspectDatabase(target: DatabaseTarget, routing: Routing): Promise<Reachability> {
  if (!routing.configured[target]) return "unused";
  let job = pending.get(target);
  if (!job || job.revision !== routing.revision) {
    const result = Promise.resolve().then(async (): Promise<Reachability> => {
      await getDatabaseTargetPrismaClient(target).$queryRaw`SELECT 1`;
      return "online";
    }).catch((): Reachability => "offline");
    job = { revision: routing.revision, result };
    pending.set(target, job);
    void result.then(() => {
      if (pending.get(target)?.result === result) pending.delete(target);
    });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([job.result, new Promise<Reachability>(resolve => {
      timer = setTimeout(() => resolve("unknown"), 1800);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export function readOverviewRouting() {
  if (getActiveDatabaseRole() === "local") return null;
  return getDatabaseRoutingStatus();
}

export async function inspectRouting(routing: Routing | null) {
  if (!routing) return { primary: "local", mode: "local", peer: "unused" } as const;
  const primary = routing.maintenance?.source ?? routing.primary;
  const [peer, emergency] = await Promise.all([
    routing.maintenance ? "unused" as const : inspectDatabase(primary === "normal" ? "redundant" : "normal", routing),
    routing.jsonEmergency.enabled ? getJsonEmergencyStatus().then(s => s.active).catch(() => null) : false,
  ]);
  const domains = Object.values(getDatabaseMirrorStatus().domains);
  return {
    primary,
    mode: routing.maintenance ? "maintenance" as const : routing.mode,
    peer,
    emergency,
    mirrorDelayed: routing.mode === "both" && domains.some(s => s.pending !== 0 || Boolean(s.error)),
  };
}

export function routingUnchanged(before: Routing | null) {
  const after = readOverviewRouting();
  return before?.revision === after?.revision && before?.mode === after?.mode
    && before?.maintenance?.source === after?.maintenance?.source;
}
