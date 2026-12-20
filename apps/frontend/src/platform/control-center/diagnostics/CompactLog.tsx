import { useLayoutEffect, useRef, type ReactNode } from "react";
import ControlIcon from "../layout/ControlIcon";
import type { DiagnosticRow } from "./diagnosticRows";

const clock = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function LogLine({ timestamp, level, summary }: { timestamp?: string; level?: string; summary: string }) {
  const ms = timestamp ? Date.parse(timestamp) : NaN;
  const message = level && summary.startsWith(level + " ") ? summary.slice(level.length + 1) : summary;
  return <>
    <time dateTime={timestamp}>{Number.isFinite(ms) ? clock.format(ms) : "        "}</time>
    <span className="cc-lv">{level || "TEXT"}</span>{message}
  </>;
}

export function DiagnosticLine({ entry, source, summary }: {
  entry: DiagnosticRow; source: string; summary: string;
}) {
  const { tone, level, timestamp, occurrences } = entry;
  const ms = timestamp ? Date.parse(timestamp) : NaN;
  const severity = tone === "warning" ? "Warnung" : level === "CRITICAL" ? "Kritisch" : "Fehler";
  const text = summary.replace(/^(?:CRITICAL|ERROR|WARN|INFO|DEBUG)\s+|^\[(?:CRITICAL ERROR|ERROR|WARN|WARNING)\]\s*/u, "")
    .replace("[Ausgabe ausgelassen]", "Meldungstext ausgeblendet")
    .replace(/^HTTP request · /u, "");
  return <>
    <span className="cc-issue-icon"><ControlIcon name={tone === "warning" ? "TriangleAlert" : "CircleAlert"} size={20}/></span>
    <span className="cc-issue-content">
      <strong>{text || "Kein Meldungstext"}</strong>
      <span className="cc-issue-info"><span>{source}</span><span>{severity}</span></span>
    </span>
    {occurrences > 1 && <span className="cc-repeat" title={occurrences + " Einträge im Ausschnitt"}
      aria-label={occurrences + " Einträge"}>{occurrences}×</span>}
    {Number.isFinite(ms) && <time dateTime={timestamp} title="Zuletzt aufgetreten">{clock.format(ms)}</time>}
    <span className="cc-issue-arrow"><ControlIcon name="ChevronDown" size={16}/></span>
  </>;
}

type Tone = "error" | "warning";
interface LogProps {
  children: ReactNode;
  diagnosis: boolean;
  onSwitch: () => void;
  controls: ReactNode;
  expanded: boolean;
  onZoom: (expanded: boolean) => void;
  onFilter: (tone: Tone) => void;
  selected: (tone: Tone) => boolean;
  errors: number;
  warnings: number;
  pending: boolean;
  failed: boolean;
  paused: boolean;
}

export default function CompactLog(props: LogProps) {
  const { expanded, onZoom, selected, onFilter, pending, failed, paused, diagnosis } = props;
  const modal = useRef<HTMLDialogElement>(null);
  const enlarge = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (expanded) modal.current?.showModal();
    else if (wasOpen.current) enlarge.current?.focus({ preventScroll: true });
    wasOpen.current = expanded;
  }, [expanded]);

  function count(tone: Tone, value: number) {
    const error = tone === "error";
    const title = selected(tone) ? "Fehler und Warnungen anzeigen" : error ? "Nur Fehler" : "Nur Warnungen";
    return (
      <button type="button" className={`cc-log-count ${value ? tone : "empty"}`} title={title}
        aria-pressed={selected(tone)} onClick={() => onFilter(tone)}>
        <ControlIcon name={value ? (error ? "CircleAlert" : "TriangleAlert") : "CircleCheck"} size={15}/>
        {value} {error ? "Fehler" : value === 1 ? "Warnung" : "Warnungen"}
      </button>
    );
  }

  const state = failed ? "failed" : pending ? "loading" : paused ? "paused" : "live";
  const panel = (
    <section className="cc-mini-log" data-view={diagnosis ? "diagnosis" : "terminal"} aria-label="Diagnose">
      <div className="cc-log-heading">
        <h2 id="cc-live-title">{diagnosis ? "Diagnose" : "Alle Meldungen"}</h2>
        <span className="cc-log-state" data-state={state} role="status">{failed ? "Status unbekannt" : pending ? "Lädt …" : paused ? "Pausiert" : "Live"}</span>
        <div className="cc-log-actions">
          {props.controls}
          <button type="button" className="cc-zoom" ref={enlarge} onClick={() => onZoom(!expanded)}
            title={expanded ? "Verkleinern" : "Terminal vergrößern"} aria-label={expanded ? "Verkleinern" : "Terminal vergrößern"}>
            <ControlIcon name={expanded ? "Minimize2" : "Maximize2"}/>
          </button>
        </div>
      </div>
      {props.children}
      <div className="cc-diagnostic-foot">
        {!pending && !failed && (props.errors + props.warnings > 0 || selected("warning") || selected("error")) &&
          <div className="cc-issue-counts" role="group" aria-label="Nach Schweregrad filtern">
            {count("error", props.errors)}{count("warning", props.warnings)}
          </div>}
        <button type="button" className="cc-view-link" onClick={props.onSwitch}>
          {diagnosis ? "Alle Meldungen" : "Zur Diagnose"}<ControlIcon name="ArrowRight" size={16}/>
        </button>
      </div>
    </section>
  );
  return expanded
    ? <dialog className="cc-zoom-dialog" ref={modal} aria-labelledby="cc-live-title" onCancel={() => onZoom(false)}>{panel}</dialog>
    : panel;
}
