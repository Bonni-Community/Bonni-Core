type Reachability = "online" | "offline" | "unknown" | "unready" | "unused";
type Metric = { percent?: number | null; available?: boolean; totalBytes?: number; usedBytes?: number };
export interface Overview {
  checkedAt: string;
  backend: {
    online?: boolean; version: string; slotName?: string; slotRole?: string; reserve?: Reachability;
    uptimeSeconds: number; startedAt: string;
  };
  database: {
    online?: boolean; label?: string;
    routing?: {
      primary: "normal" | "redundant" | "local";
      mode: "normal" | "redundant" | "local" | "both" | "maintenance";
      peer?: Reachability; emergency?: boolean | null; mirrorDelayed?: boolean;
    } | null;
  };
  accounts?: { total: number; active: number } | null;
  system: {
    hostname?: string; displayName?: string;
    cpu: Metric & { cores?: number; model?: string }; memory: Metric; storage: Metric;
  };
}

type State = "ok" | "warning" | "failed" | "unknown";
function status(label: string, state: State = "ok", detail = "") {
  return { label, state, detail };
}
const unknown = status("Unbekannt", "unknown");
const roles: Record<string, string> = {
  active: "Normal aktiv", emergency: "Redundant aktiv", redundant: "Redundant aktiv",
  candidate: "Kandidat", previous: "Vorheriges Backend", installer: "Installation", idle: "Leerlauf",
};

export function backendStatus(backend?: Overview["backend"]) {
  if (backend?.online === false) return status("Offline", "failed");
  if (backend?.online !== true) return unknown;
  const name = roles[backend.slotRole ?? ""] ?? backend.slotName ?? "Online";
  if (backend.reserve === "unready") return status(name, "warning", "Reserve nicht bereit");
  return status(name, "ok", backend.reserve === "online" ? "Reserve online" : "");
}

export function databaseStatus(db?: Overview["database"]) {
  const r = db?.routing;
  if (r?.emergency) return status("JSON-Notlauf", "warning");
  if (r?.emergency === null) return status("Notlauf ungeprüft", "unknown");
  if (db?.online === false) return status("Offline", "failed", r?.peer === "online" ? "Reserve online" : "");
  if (!db?.online || r === null) return unknown;
  if (!r) return status("Online"); // Older backends do not report the active route.
  const primary = { normal: "Normal", redundant: "Redundant", local: "Lokal" }[r.primary];
  if (!primary) return unknown;
  if (r.mode === "maintenance") return status(primary + " aktiv", "warning", "Abgleich läuft");
  if (r.mode === "both") {
    if (r.peer !== "online") return status("Normal aktiv", "warning",
      r.peer === "offline" ? "Spiegel offline" : "Spiegel ungeprüft");
    return r.mirrorDelayed
      ? status("Normal aktiv", "warning", "Spiegelung offen")
      : status("Normal + Redundant");
  }
  return status(primary + " aktiv", "ok", r.peer === "online" ? "Reserve online" : "");
}

function bytes(value: number | undefined, scale: number) {
  return ((value ?? 0) / scale).toLocaleString("de-DE", { maximumFractionDigits: 1 });
}

function capacity(value?: Metric) {
  if (!value?.totalBytes || !Number.isFinite(value.usedBytes)) return "Keine Messung";
  const exponent = Math.min(4, Math.max(0, Math.floor(Math.log(value.totalBytes) / Math.log(1024))));
  const scale = 1024 ** exponent;
  return `${bytes(value.usedBytes, scale)} von ${bytes(value.totalBytes, scale)} ${["B","KB","MB","GB","TB"][exponent]}`;
}

function gauge(name: string, color: string, metric: Metric | undefined, detail: string) {
  const percent = metric?.available !== false && typeof metric?.percent === "number" && Number.isFinite(metric.percent)
    ? Math.min(100, Math.max(0, Math.round(metric.percent))) : null;
  return { name, color, percent, detail: percent === null ? "Keine Messung" : detail };
}

export function overviewSummary(data: Overview | null) {
  const system = data?.system;
  const cores = system?.cpu?.cores;
  const accounts = data?.accounts;
  return {
    name: system?.displayName || system?.hostname || "Bonni Core",
    backend: backendStatus(data?.backend),
    database: databaseStatus(data?.database),
    version: data?.database?.online && data.database.routing !== null ? data.database.label : undefined,
    users: accounts ? `${accounts.active} von ${accounts.total} aktiv` : "Unbekannt",
    gauges: [
      gauge("CPU", "#20836f", system?.cpu, cores ? `${cores} ${cores === 1 ? "Kern" : "Kerne"}` : "Prozessor"),
      gauge("Arbeitsspeicher", "#5478bd", system?.memory, capacity(system?.memory)),
      gauge("Speicherplatz", "#d86227", system?.storage, capacity(system?.storage)),
    ],
  };
}

export function overviewReport(data: Overview) {
  const { name, backend, database, version, users, gauges } = overviewSummary(data);
  const items = [
    ["Bonni Core", name, data.backend.version],
    ["Stand", new Date(data.checkedAt).toLocaleString("de-DE")],
    ["Backend", backend.label, backend.detail, data.backend.slotName],
    ["Backend-Start", new Date(data.backend.startedAt).toLocaleString("de-DE")],
    ["Datenbank", database.label, database.detail, version],
    ["Benutzer", users],
    ...gauges.map(g => [g.name, g.percent === null ? "" : g.percent + " %", g.detail]),
  ];
  return items.map(row => row.filter(Boolean).join(" · ")).join("\r\n");
}
