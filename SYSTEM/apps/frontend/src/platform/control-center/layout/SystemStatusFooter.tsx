import { overviewSummary, type Overview } from "./overviewStatus";

function Indicator({ value }: { value: ReturnType<typeof overviewSummary>["backend"] }) {
  return <>
    <i className={`cc-dot is-${value.state}`} aria-hidden="true" />
    <b>{value.label}</b>
    {value.detail && <span>· {value.detail}</span>}
  </>;
}

interface FooterProps {
  overview: Overview | null;
  onNavigate: (key: "server" | "user") => void;
}

export default function SystemStatusFooter({overview,onNavigate}: FooterProps) {
  const {name,backend,database,version,users} = overviewSummary(overview);
  const toServer = () => onNavigate("server");
  return (
    <footer className="cc-overview-foot" aria-label="Systemstatus" aria-live="polite">
      <div>
        <button type="button" onClick={toServer}>
          <i className={`cc-dot is-${overview?.backend?.online ? "ok" : "unknown"}`} aria-hidden="true"/>
          <b>{name}</b> {overview?.backend?.online ? "Online" : "Status offen"}
        </button>
        <button type="button" onClick={toServer} title={overview?.backend?.slotName}>
          Backend <Indicator value={backend}/>
        </button>
        <button type="button" onClick={toServer}>
          Datenbank <Indicator value={database}/>
          {version && <span className="cc-db-version">· {version}</span>}
        </button>
        <button type="button" onClick={() => onNavigate("user")} title="Benutzer und Administratoren ohne technische Konten">
          Benutzer <b>{users}</b>
        </button>
      </div>
    </footer>
  );
}
