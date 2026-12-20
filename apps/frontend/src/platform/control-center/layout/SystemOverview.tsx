import { useCallback, useState } from "react";
import SystemStatusFooter from "./SystemStatusFooter";
import ControlIcon from "./ControlIcon";
import LiveLogTerminal from "../diagnostics/LiveLogTerminal.jsx";
import { overviewReport, overviewSummary, type Overview } from "./overviewStatus";

interface Props {
  overview: Overview | null;
  token: string;
  onNavigate: (key: "system" | "server" | "user") => void;
}

function downloadReport(data: Overview) {
  const blob = new Blob(["\uFEFF", overviewReport(data)], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `Bonni-Systemstatus-${data.checkedAt.slice(0, 10)}.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export default function SystemOverview({ overview, token, onNavigate }: Props) {
  const [denied, setDenied] = useState(false);
  const denyAccess = useCallback(() => setDenied(true), []);
  const { gauges } = overviewSummary(overview);
  const toSystem = () => onNavigate("system");
  return (
    <div className="cc-overview">
      <section className="cc-overview-body" aria-label="Dashboard">
        <div className="cc-overview-title">
          <h1>Dashboard</h1>
          <button type="button" className="cc-report" disabled={!overview}
            aria-label="Bericht exportieren" onClick={() => overview && downloadReport(overview)}>
            <ControlIcon name="Download" /> Bericht<span> exportieren</span>
          </button>
        </div>
        <div className="cc-overview-columns">
          <section className="cc-load">
            <div className="cc-load-heading">
              <h2>Auslastung</h2>
              <button type="button" onClick={toSystem}>Details <ControlIcon name="ArrowRight"/></button>
            </div>
            <div className="cc-gauges">
              {gauges.map(({ name, color, percent, detail }) => (
                <button key={name} type="button" className="cc-gauge" onClick={toSystem}>
                  <span className="cc-gauge-ring">
                    <svg viewBox="0 0 120 120" aria-hidden="true">
                      <circle cx="60" cy="60" r="52" fill="none" stroke="#e9edf3" strokeWidth="9" />
                      {percent !== null && percent > 0 && <circle cx="60" cy="60" r="52" fill="none" stroke={color}
                        strokeWidth="9" pathLength="100" strokeDasharray={`${percent} ${100-percent}`}
                        transform="rotate(-90 60 60)" strokeLinecap="round" />}
                    </svg>
                    <strong>{percent ?? "–"}{percent !== null && <small>%</small>}</strong>
                  </span>
                  <b>{name}</b>
                  <span>{detail}</span>
                </button>
              ))}
            </div>
          </section>
          {denied ? <section className="cc-mini-log"><h2>Diagnose</h2><p>Keine Berechtigung für das Protokoll.</p></section>
            : <LiveLogTerminal token={token} compact onAccessDenied={denyAccess} />}
        </div>
      </section>
      <SystemStatusFooter overview={overview} onNavigate={onNavigate}/>
    </div>
  );
}
