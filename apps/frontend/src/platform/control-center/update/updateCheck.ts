/** A successful HTTP exchange does not imply that a release was verified. */
type CheckResponse = {
  ok?: boolean;
  warning?: string;
  localSourceUpdate?: { state?: string };
};
type Status = {
  updateAvailable?: boolean;
  updateKind?: string;
  releaseSource?: { manifestConfigured?: boolean };
  releaseRunner?: { available?: boolean; reason?: string | null };
  runner?: { available?: boolean; reason?: string | null };
  compatibility?: { ok?: boolean; incompatible?: { name?: string; key?: string }[] };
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

export function releaseBlock(status?: Status | null): string {
  if (!status?.updateAvailable || status.updateKind === "local-source") return "";
  if (status.compatibility?.ok === false) {
    const names = status.compatibility.incompatible?.map(m => m.name || m.key).filter(Boolean).join(", ");
    return names ? `Für die Zielversion fehlt die Modulfreigabe für ${names}.`
      : "Mindestens ein Modul ist für diese Version noch nicht freigegeben.";
  }
  const runner = status.releaseRunner || status.runner;
  if (runner?.available === false) return runner.reason || "Der Update-Dienst ist nicht bereit.";
  return status.installation?.allowed === false ? status.installation.reason || "Die Installation ist gesperrt." : "";
}

export function developmentBuild(version: string | undefined): boolean {
  return /(?:-x|\+[a-z]+)-DEV\.?\d+$/i.test(version || "");
}
