/** A successful HTTP exchange does not imply that a release was verified. */
type CheckResponse = {
  ok?: boolean;
  warning?: string;
  localSourceUpdate?: { state?: string };
};
type ModuleCheck = {
  key?: string;
  name?: string;
  version?: string;
  enabled?: boolean;
  ok?: boolean;
  state?: "unchanged" | "inactive" | "blocked";
  reasons?: string[];
  compatibility?: { compatibilityProfile?: string | null } | null;
};
type Status = {
  updateAvailable?: boolean;
  updateKind?: string;
  releaseSource?: { manifestConfigured?: boolean };
  releaseRunner?: { available?: boolean; reason?: string | null };
  runner?: { available?: boolean; reason?: string | null };
  targetVersion?: string;
  localSourceUpdate?: { to?: { coreVersion?: string } };
  compatibility?: {
    ok?: boolean;
    targetCoreVersion?: string;
    modules?: ModuleCheck[];
    incompatible?: ModuleCheck[];
  } | null;
  installation?: { allowed?: boolean; reason?: string | null };
};

function releaseWarning(raw: string): string {
  // Avoid exposing remote response bodies, private URLs or paths in the UI.
  const http = /\bHTTP\s+([1-5]\d\d)\b/i.exec(raw)?.[1];
  if (http === "404") return "Die Updatequelle hat das signierte Manifest nicht gefunden (HTTP 404). Ein Installations-ZIP allein reicht nicht aus.";
  if (http) return `Die Updatequelle antwortet mit HTTP ${http}. Die Online-Prüfung ist unvollständig.`;
  if (/signatur|signature|trusted.key|public.key/i.test(raw)) return "Die Signatur der Versionsdatei konnte nicht bestätigt werden. Bitte den hinterlegten öffentlichen Schlüssel prüfen.";
  if (/timeout|timed out|fetch failed|ENOTFOUND|ECONN/i.test(raw)) return "Die Updatequelle war nicht erreichbar. Bitte die Verbindung prüfen und die Suche wiederholen.";
  return "Die Online-Prüfung ist fehlgeschlagen. Bitte die Updatequelle und die signierte Versionsdatei prüfen.";
}

export function checkNotice(release?: CheckResponse | null, local?: CheckResponse | null): string {
  const notices: string[] = [];
  if (release?.warning) notices.push(releaseWarning(String(release.warning)));
  else if (release?.ok !== true && release?.localSourceUpdate?.state !== "invalid")
    notices.push("Die Online-Prüfung wurde nicht bestätigt. Bitte die Suche wiederholen.");
  if (local?.ok === false || local?.localSourceUpdate?.state === "invalid" || release?.localSourceUpdate?.state === "invalid")
    notices.push("Das lokale Updatepaket ist ungültig. Bitte Paket und Ausgangsversion prüfen.");
  return notices.join(" ");
}

export function sourceNotice(status?: Status | null): string {
  return status?.releaseSource?.manifestConfigured === false
    ? "Die Online-Suche ist nicht eingerichtet. Bonni prüft nur lokale oder bereits gespeicherte Pakete."
    : "";
}

function isDisplayLabel(value: unknown): value is string {
  return typeof value === "string" && /^[\p{L}\p{M}\d ._&+()–-]{1,90}$/u.test(value);
}

function moduleReason(raw: string): string {
  if (typeof raw !== "string") return "Die Kompatibilität konnte nicht bestätigt werden.";
  // Only render known messages. Other checks can contain internal paths or URLs.
  if (/^Bonni Core [vV]?\d[\da-zA-Z.+_-]{0,62} oder neuer wird benötigt\.$/.test(raw)
    || /^Abhängigkeit [\w.-]{1,80} ist nicht (aktiviert|installiert)\.$/.test(raw)) return raw;
  if ([
    "Das aktive Paket fehlt oder kann nicht eindeutig zugeordnet werden.",
    "Paketversion oder Schnittstellen stimmen nicht mit der installierten Fassung überein.",
    "Installierte Apps und Add-ons konnten nicht zuverlässig geprüft werden.",
    "Die benötigte Version der Modullaufzeit wird nicht unterstützt.",
    "Die benötigten Core-Schnittstellen sind nicht prüfbar.",
  ].includes(raw)) return raw;
  const port = /^Schnittstelle (\w{1,50}) in Version ((?:bonni\.[a-z-]{1,60}\/v\d{1,4}|scoped-v\d{1,4})) ist nicht verfügbar\.$/.exec(raw);
  if (port) return `Die Schnittstelle ${port[2]} ist nicht verfügbar.`;
  const grant = /^Die Freigabe für die Schnittstelle (\w{1,50}) fehlt in dependsOn\.$/.exec(raw);
  if (grant) return `Im Paket fehlt die Freigabe für die Schnittstelle ${grant[1]}.`;
  const maximum = /^Bonni Core [\w.+-]+ ist neuer als die unterstützte Version ([vV]?\d[\da-zA-Z.+_-]{0,62})\.$/.exec(raw);
  if (maximum) return `Dieses Paket unterstützt Bonni Core nur bis Version ${maximum[1]}.`;
  if (/Hub-Add-on/i.test(raw)) return "Das benötigte Hub-Add-on fehlt oder ist deaktiviert.";
  if (/Paketbeschreibung|Manifest/i.test(raw)) return "Die Paketbeschreibung fehlt oder ist ungültig.";
  if (/Gourmet/i.test(raw)) return "Die benötigte Gourmet-Schnittstelle ist nicht verfügbar.";
  if (/Schnittstelle|Vertrag|Funktion|Dienst|\bAPI\b/i.test(raw)) return "Eine benötigte Schnittstelle ist nicht verfügbar.";
  if (/Version|Linie|Core-x/i.test(raw)) return "Die angegebene Core-Version wird nicht unterstützt.";
  return "Die Kompatibilität konnte nicht bestätigt werden.";
}

export function moduleImpact(status?: Status | null) {
  const result = status?.compatibility;
  if (!status?.updateAvailable || !result) return null;
  const target = status.updateKind === "local-source"
    ? status.localSourceUpdate?.to?.coreVersion || status.targetVersion : status.targetVersion;
  if (target && result.targetCoreVersion && target !== result.targetCoreVersion) return null;

  const modules = Array.isArray(result.modules) ? result.modules : [];
  const conflicts = Array.isArray(result.incompatible) ? result.incompatible : [];
  const entries = new Map<string, ModuleCheck>();
  for (const entry of modules) {
    const key = entry?.key || entry?.name;
    if (key) entries.set(key, entry);
  }
  for (const entry of conflicts) {
    const key = entry?.key || entry?.name;
    if (key) entries.set(key, { ...entries.get(key), ...entry, state: "blocked" });
  }
  const kept = [];
  const blocked = [];
  for (const entry of entries.values()) {
    const name = [entry.name, entry.key].find(isDisplayLabel) || "Unbekanntes Paket";
    const profile = entry.compatibility?.compatibilityProfile;
    const compatibilityProfile = isDisplayLabel(profile) ? profile : undefined;
    const version = typeof entry.version === "string" && /^[vV]?\d[\da-zA-Z.+_-]{0,62}$/.test(entry.version) ? entry.version : undefined;
    if (entry.state === "blocked" || entry.ok === false) {
      const reasons = Array.isArray(entry.reasons) && entry.reasons.length ? entry.reasons : [""];
      blocked.push({ name, version, compatibilityProfile, reasons: [...new Set(reasons.map(moduleReason))] });
    } else if (entry.ok === true || entry.state === "inactive" || entry.state === "unchanged") {
      const inactive = entry.state === "inactive" || entry.enabled === false;
      kept.push({ name, version, compatibilityProfile, inactive });
    }
  }
  const block = blocked.length ? `Kompatibilität für ${blocked.map(entry => entry.name).join(", ")} nicht bestätigt.`
    : result.ok === false ? "Die Kompatibilität der installierten Pakete ist nicht bestätigt." : "";
  return { kept, blocked, block };
}

export function releaseBlock(status?: Status | null, impact = moduleImpact(status)): string {
  if (!status?.updateAvailable) return "";
  if (impact?.block) return impact.block;
  if (status.updateKind === "local-source") return "";
  const runner = status.releaseRunner || status.runner;
  if (runner?.available === false) return runner.reason || "Der Update-Dienst ist nicht bereit.";
  return status.installation?.allowed === false ? status.installation.reason || "Die Installation ist gesperrt." : "";
}

export function developmentBuild(version: string | undefined): boolean {
  return /(?:-x|\+[a-z]+)-DEV\.?\d+$/i.test(version || "");
}
