import { formatBonniVersion } from "./localUpdatePresentation.js";

function ModuleLabel({ entry }) {
  return (
    <span>
      <strong>{entry.name}</strong>{entry.version && <> · {formatBonniVersion(entry.version)}</>}
      {entry.compatibilityProfile && <small>Kompatibilitätsprofil {entry.compatibilityProfile}</small>}
    </span>
  );
}

export default function CoreUpdateModules({ impact }) {
  if (!impact || (!impact.kept.length && !impact.blocked.length)) return null;
  const { kept, blocked } = impact;
  return (
    <section className="cc-update-page-card cc-update-modules" aria-label="Apps und Add-ons">
      <span>Apps und Add-ons</span>
      {blocked.map((entry, index) => (
        <div className="cc-update-modules__conflict" key={index}>
          <ModuleLabel entry={entry} />
          <p>Verhindert das Core-Update</p>
          {entry.reasons.map(reason => <p key={reason}>{reason}</p>)}
        </div>
      ))}
      {kept.length > 0 && (
        <details>
          <summary>{kept.length === 1 ? "1 Paket behält seine Version" : `${kept.length} Pakete behalten ihre Version`}</summary>
          <ul>
            {kept.map((entry, index) => (
              <li key={index}>
                <ModuleLabel entry={entry} />
                <span>{entry.inactive ? "Bleibt deaktiviert" : "Unverändert"}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
