import { formatBonniCoreVersion } from "./localUpdatePresentation.js";

import { developmentBuild } from "./updateCheck.ts";

const FALLBACK_SOURCE = Object.freeze({
  provider: "github",
  repository: "Bonni-Community/bonni-core",
  repositoryUrl: "https://github.com/Bonni-Community/bonni-core",
  releasesUrl: "https://github.com/Bonni-Community/bonni-core/releases",
  latestManifestUrl: "https://github.com/Bonni-Community/bonni-core/releases/latest/download/manifest.json",
  destination: "UPDATE",
  signedCatalogConnected: false,
  batchInstallationSupported: false,
});

function packageStateLabel(state) {
  const normalized = String(state || "pending").trim().toLowerCase();
  if (["verified", "ready"].includes(normalized)) return "Geprüft";
  if (["downloading", "running"].includes(normalized)) return "Wird geladen";
  if (normalized === "installing") return "Wird installiert";
  if (["rolling-back", "rolled-back"].includes(normalized)) return "Rückkehr zur Vorversion";
  if (["installed", "completed"].includes(normalized)) return "Installiert";
  if (normalized === "failed") return "Fehler";
  return "Vorgemerkt";
}

export default function CoreReleaseOverview({ status }) {
  const source = { ...FALLBACK_SOURCE, ...(status?.releaseSource || {}) };
  const plan = status?.releasePlan && typeof status.releasePlan === "object"
    ? status.releasePlan
    : null;
  const packages = Array.isArray(plan?.packages) ? plan.packages : [];
  const currentVersion = formatBonniCoreVersion(plan?.currentVersion || status?.currentVersion);
  const targetVersion = formatBonniCoreVersion(plan?.targetVersion || status?.targetVersion);
  const availableVersion = targetVersion === "—" || targetVersion === currentVersion
    ? "Noch nicht gemeldet"
    : targetVersion;
  if (!status) return null;
  const configured = source.manifestConfigured === true;
  const connected = source.signedCatalogConnected === true;
  const runner = status?.releaseRunner || status?.runner;
  const dev = developmentBuild(status?.currentVersion);

  return (
    <section className="cc-update-page-card cc-core-release-source" aria-labelledby="cc-core-release-source-title">
      <div className="cc-update-page-section-title">
        <div>
          <span>Updatequelle</span>
          <h2 id="cc-core-release-source-title">Stabile Versionen von Bonni Core</h2>
        </div>
        <b className={connected ? "is-connected" : "is-prepared"}>
          {!configured ? "Offline" : connected ? "Signiertes Paket vorhanden" : "Quelle eingerichtet"}
        </b>
      </div>

      <p className="cc-core-release-source__summary">
        {dev ? "Du verwendest eine DEV-Version. Die Online-Suche prüft nur stabile Releases. Neuere DEV-Versionen und Quellcode-ZIPs erscheinen hier nicht als Update."
          : "Die Online-Suche prüft signierte, stabile Releases für diesen Server."}
      </p>

      <dl className="cc-core-release-source__facts">
        <div><dt>Installiert</dt><dd>{currentVersion}</dd></div>
        <div><dt>Geprüfte Zielversion</dt><dd>{availableVersion}</dd></div>
        <div><dt>Updatepakete</dt><dd>{packages.length || "—"}</dd></div>
        <div><dt>Update-Dienst</dt><dd>{runner?.available === true ? "Bereit" : runner?.available === false ? "Nicht bereit" : "Unbekannt"}</dd></div>
      </dl>

      {packages.length ? (
        <ol className="cc-core-release-source__chain" aria-label="Erkannte Updatepakete">
          {packages.map((entry, index) => (
            <li key={entry.packageId || entry.releaseId || `${entry.fromVersion}-${entry.toVersion}-${index}`}>
              <span>{index + 1}</span>
              <div>
                <strong>{formatBonniCoreVersion(entry.fromVersion)} → {formatBonniCoreVersion(entry.toVersion)}</strong>
                <small>{packageStateLabel(entry.status)}</small>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <div className="cc-core-release-source__notice" role="status">
          <strong>{configured ? "Keine passende Versionsdatei bestätigt" : "Online-Quelle nicht eingerichtet"}</strong>
          <p>{configured ? "Für ein Update braucht Bonni ein gültiges signiertes Manifest und das passende Systemimage."
            : "Für die Online-Suche muss die Adresse des signierten Manifests auf dem Server über BONNI_UPDATE_MANIFEST_URL eingerichtet sein."}</p>
        </div>
      )}

      {!status?.updateAvailable && runner?.available === false && (
        <div className="cc-core-release-source__notice"><strong>Installation nicht bereit</strong>
          <p>{runner.reason || "Der Server hat die Bereitschaft des Update-Dienstes noch nicht bestätigt."}</p>
        </div>
      )}
      <a href={source.repositoryUrl} target="_blank" rel="noreferrer">
        {source.repository} auf GitHub öffnen
      </a>
    </section>
  );
}
