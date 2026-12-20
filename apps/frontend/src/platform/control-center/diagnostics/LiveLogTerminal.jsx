import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fetchCoreLiveLog } from "../../../system/api/systemDiagnosticsApi.js";
import { fetchModulePackages, modulePackageDisplayName, modulePackageId } from "../../../system/feature-modules/featureModuleApi.js";
import ControlIcon from "../layout/ControlIcon";
import CompactLog, { DiagnosticLine, LogLine } from "./CompactLog";
import "./CoreDiagnosticsPage.css";
import TerminalLegend from "../terminal/TerminalLegend.jsx";
import { parseLiveLogLine } from "../terminal/terminalLogTone.js";
import { diagnosticEntries, diagnosticSource, groupDiagnostics } from "./diagnosticRows";
import { applicationId, filterLiveLogEntries, liveLogApplicationOptions } from "./liveLogFilter.js";
import { liveLogDetails, liveLogSummary } from "./liveLogFailure.js";

const defaultFilters = { allMessages: false, focus: null, query: "", hiddenTones: new Set(), application: "all" };

function logSelection(log) {
  const selection = log?.ownerDocument.getSelection();
  return selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(log)
    ? selection : null;
}

const localTime = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "medium" });

function LogDetails({ entry, entries, applicationName }) {
  const fields = liveLogDetails(entry, entries, applicationName);
  if (entry.occurrences) {
    // The full terminal keeps the original UTC timestamp.
    const time = fields.find(([label]) => label === "Zeitpunkt (UTC)");
    if (time && Number.isFinite(Date.parse(entry.timestamp))) {
      time[0] = entry.occurrences > 1 ? "Zuletzt" : "Zeitpunkt";
      time[1] = localTime.format(Date.parse(entry.timestamp));
      if (entry.occurrences > 1 && Number.isFinite(Date.parse(entry.firstSeen))) {
        fields.splice(fields.indexOf(time), 0, ["Erstmals", localTime.format(Date.parse(entry.firstSeen))]);
      }
    }
    if (entry.occurrences > 1) fields.push(["Einträge", entry.occurrences + " im Ausschnitt · Details zum letzten Eintrag"]);
    if (!fields.length) fields.push(["Meldung", entry.message]);
  }
  if (!fields.length) return null;
  return (
    <dl className="cc-live-terminal__details">
      {fields.map(([label, value]) => (
        <Fragment key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

export default function LiveLogTerminal({ token, onAccessDenied, compact = false }) {
  const [big, setBig] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [appOpen, setAppOpen] = useState(false);
  const search = useRef(null);
  const searchToggle = useRef(null);
  const [loaded, setLoaded] = useState(false);
  const heldScroll = useRef(0);
  const [logLines, setLogLines] = useState([]);
  const [heldLines, setHeldLines] = useState(null);
  const [expandedRow, setExpandedRow] = useState(null);
  const [filters, setFilters] = useState(defaultFilters);
  const [moduleNames, setModuleNames] = useState(() => new Map());
  const [connectionFailed, setConnectionFailed] = useState(false);
  const output = useRef(null);
  const displayedLines = heldLines ?? logLines;
  const entries = useMemo(() => displayedLines.map(parseLiveLogLine), [displayedLines]);
  const diagnosis = compact && !filters.allMessages;
  const diagnostics = useMemo(() => compact ? diagnosticEntries(entries) : [], [compact, entries]);
  const matching = useMemo(() => {
    if (!compact) return [];
    // The full terminal includes system context. A diagnosis scoped to one
    // app should show only that app, even if unrelated system alerts exist.
    const candidates = ["all", "none"].includes(filters.application) ? diagnostics : diagnostics.filter(e => e.moduleId);
    return filterLiveLogEntries(candidates, { ...filters, hiddenTones: new Set() }, moduleNames, entry => {
      const app = moduleNames.get(applicationId(entry.moduleId, moduleNames));
      return [entry.tone === "warning" ? "Warnung" : "Fehler", diagnosticSource(entry, app)].join(" ");
    });
  }, [compact, diagnostics, filters, moduleNames]);
  const visibleEntries = useMemo(() => diagnosis
    ? groupDiagnostics(filters.focus ? matching.filter(entry => entry.tone === filters.focus) : matching).reverse()
    : filterLiveLogEntries(entries, filters, moduleNames), [diagnosis, entries, matching, filters, moduleNames]);
  const applications = useMemo(() => [
    ["all", "Anwendung"],
    ...liveLogApplicationOptions(entries, moduleNames, filters.application),
    ["none", "Anwendungen ausblenden"],
  ], [entries, moduleNames, filters.application]);
  const isFiltered = Boolean(filters.focus || filters.query.trim() || filters.hiddenTones.size || filters.application !== "all");

  useEffect(() => {
    if (searchOpen && diagnosis) search.current?.focus({ preventScroll: true });
  }, [searchOpen, diagnosis]);

  useEffect(() => {
    setSearchOpen(false);
    setAppOpen(false);
    setLoaded(false);
    setHeldLines(null);
    setExpandedRow(null);
    setLogLines([]);
    setFilters(defaultFilters);
    setModuleNames(new Map());
    setConnectionFailed(false);
    if (!token) return undefined;

    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6_000)]);
    void fetchModulePackages(token, { signal }).then(packages => {
      if (!signal.aborted) setModuleNames(new Map(packages.map(item => [modulePackageId(item), String(modulePackageDisplayName(item))])));
    }).catch(() => { /* Raw log text remains searchable if package names are unavailable. */ });
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    if (!token) return undefined;
    let pending;
    let disposed = false;

    async function poll() {
      if (pending || (compact && document.hidden)) return;
      pending = new AbortController();
      try {
        const signal = AbortSignal.any([pending.signal, AbortSignal.timeout(6_000)]);
        const response = await fetchCoreLiveLog(token, { signal });
        if (disposed) return;
        if (!Array.isArray(response?.logLines)) {
          setConnectionFailed(true);
          return;
        }
        setLoaded(true);
        setLogLines(previous => previous.length === response.logLines.length
          && previous.every((line, index) => line === response.logLines[index]) ? previous : response.logLines);
        setConnectionFailed(false);
      } catch (error) {
        if (disposed) return;
        if (error?.status === 401 || error?.status === 403) {
          setLogLines([]);
          setHeldLines(null);
          setExpandedRow(null);
          onAccessDenied?.();
        }
        setConnectionFailed(true);
      } finally {
        pending = undefined;
      }
    }

    poll();
    const timer = window.setInterval(poll, 1_000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      document.removeEventListener("visibilitychange", poll);
      disposed = true;
      window.clearInterval(timer);
      pending?.abort();
    };
  }, [token, onAccessDenied, compact]);

  useLayoutEffect(() => {
    if (heldLines === null && output.current) output.current.scrollTop = diagnosis ? 0 : output.current.scrollHeight;
  }, [visibleEntries, heldLines, big, diagnosis]);

  useLayoutEffect(() => {
    if (output.current && heldLines !== null) output.current.scrollTop = heldScroll.current;
  }, [big]);

  useLayoutEffect(() => {
    if (expandedRow !== null) {
      const log = output.current;
      const row = log?.querySelector("details[open]");
      if (diagnosis && row) {
        const bounds = row.getBoundingClientRect();
        const view = log.getBoundingClientRect();
        log.scrollTop += Math.min(bounds.top - view.top, Math.max(0, bounds.bottom - view.bottom));
      } else row?.querySelector("dl")?.scrollIntoView({ block: "nearest" });
    }
  }, [expandedRow, big, diagnosis]);

  useEffect(() => {
    if (heldLines !== null) return undefined;
    function holdSelection() {
      if (logSelection(output.current)) setHeldLines(logLines);
    }
    document.addEventListener("selectionchange", holdSelection);
    return () => document.removeEventListener("selectionchange", holdSelection);
  }, [heldLines, logLines]);

  function holdReadingPosition(event) {
    const log = event.currentTarget;
    heldScroll.current = log.scrollTop;
    const distance = diagnosis ? log.scrollTop : log.scrollHeight - log.clientHeight - log.scrollTop;
    if (heldLines === null && distance > 24) {
      setHeldLines(logLines);
    }
  }

  function selectLogText(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "a") return;
    const log = event.currentTarget;
    const selection = log.ownerDocument.getSelection();
    if (!selection) return;
    event.preventDefault();
    selection.selectAllChildren(log);
  }

  function updateFilter(event) {
    const { name, value } = event.target;
    setFilters(previous => ({
      ...previous, [name]: value,
      ...(name === "application" && previous.hiddenTones.has("application") ? { hiddenTones: new Set() } : {}),
    }));
    followLatest();
  }

  function toggleTone(tone) {
    setFilters(previous => {
      const hiddenTones = new Set(previous.hiddenTones);
      if (!hiddenTones.delete(tone)) hiddenTones.add(tone);
      return { ...previous, hiddenTones };
    });
    followLatest();
  }

  function renderLegendItem(tone, label) {
    if (tone === "application") {
      const selectedLabel = applications.find(([id]) => id === filters.application)?.[1] ?? label;
      return (
        <label className="bonni-terminal-legend__application" data-hidden={filters.application === "none" || filters.hiddenTones.has("application")}>
          <span aria-hidden="true">{compact && filters.application === "none" ? label : selectedLabel}{compact && " ⌄"}</span>
          <select
            name="application"
            aria-label="Anwendung auswählen"
            title="Anwendung auswählen"
            value={filters.application}
            onChange={updateFilter}
          >
            {applications.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      );
    }
    const shown = !filters.hiddenTones.has(tone);
    return (
      <button type="button" aria-pressed={shown} title={`${label} ${shown ? "ausblenden" : "einblenden"}`} onClick={() => toggleTone(tone)}>
        {label}
      </button>
    );
  }

  function followLatest() {
    logSelection(output.current)?.removeAllRanges();
    setExpandedRow(null);
    setHeldLines(null);
  }

  function toggleDetails(event, key, entry, applicationName) {
    event.preventDefault();
    if (event.detail > 0 && logSelection(event.currentTarget)) return;
    const open = expandedRow !== key;
    const summary = event.currentTarget;
    if (!diagnosis && open && summary.scrollWidth <= summary.clientWidth && !liveLogDetails(entry, entries, applicationName).length) return;
    setExpandedRow(open ? key : null);
    if (open && heldLines === null) setHeldLines(logLines);
    if (!open && diagnosis && (heldScroll.current <= 24 || visibleEntries.length <= 3)) setHeldLines(null);
  }

  function changeView(allMessages, focus = null) {
    setFilters(previous => ({ ...previous, allMessages, focus, hiddenTones: new Set() }));
    followLatest();
  }

  function emptyMessage() {
    if (connectionFailed) return null;
    if (compact && !loaded) return "Diagnose wird geladen …";
    if (isFiltered) return "Keine passenden Meldungen.";
    if (diagnosis && !entries.length) return "Noch keine Protokolleinträge im aktuellen Ausschnitt.";
    if (diagnosis) return (
      <div className="cc-no-issues" role="status">
        <ControlIcon name="CircleCheck" size={30}/>
        <strong>Keine Auffälligkeiten</strong>
        <span>Im aktuellen Ausschnitt gibt es keine Fehler oder Warnungen.</span>
      </div>
    );
    return "Warte auf Hintergrundmeldungen …";
  }

  function closeSearch() {
    setSearchOpen(false);
    setFilters(previous => ({ ...previous, query: "" }));
    followLatest();
    searchToggle.current?.focus();
  }

  const showSearch = !diagnosis || searchOpen || Boolean(filters.query);
  const showApp = diagnosis && (appOpen || filters.application !== "all");
  const controls = diagnosis && <>
    {heldLines && <button type="button" className="cc-resume" onClick={followLatest}
      aria-label="Zu neuesten Meldungen" title="Zu neuesten Meldungen"><ControlIcon name="RefreshCw" size={16}/></button>}
    <button type="button" aria-label="Suche" title="Meldungen durchsuchen" ref={searchToggle}
      aria-expanded={showSearch} onClick={() => showSearch ? closeSearch() : setSearchOpen(true)}>
      <ControlIcon name="Search" size={18}/>
    </button>
    <button type="button" aria-label="Anwendungsfilter" title="Nach Anwendung filtern" aria-expanded={showApp}
      onClick={() => {
        if (showApp) {
          setFilters(previous => ({ ...previous, application: "all" }));
          followLatest();
        }
        setAppOpen(!showApp);
      }}><ControlIcon name="Filter" size={18}/></button>
  </>;

  const terminal = (
    <section className="cc-live-terminal" aria-label={diagnosis ? "Diagnosemeldungen" : "Live-Terminal für Hintergrundmeldungen"}>
      {(showSearch || showApp) && <div className="cc-live-terminal__search" role="search" aria-label="Live-Protokoll durchsuchen">
        {showSearch && <label>
          {compact ? <ControlIcon name="Search" size={15}/> : "Meldungen durchsuchen"}
          <input ref={search} aria-label="Meldungen durchsuchen" type="search" name="query" value={filters.query}
            placeholder="Meldung oder App" onChange={updateFilter}
            onKeyDown={event => {
              if (diagnosis && event.key === "Escape") { event.preventDefault(); closeSearch(); }
            }}/>
        </label>}
        {showApp && <select name="application" aria-label="Anwendung auswählen" value={filters.application} onChange={updateFilter}>
          {applications.map(([id, name]) => <option key={id} value={id}>
            {id === "all" ? "Alle Anwendungen" : id === "none" ? "Nur System" : name}
          </option>)}
        </select>}
        {connectionFailed && !compact && <small role="status">Verbindung wird erneut geprüft</small>}
        {heldLines && !diagnosis ? (
          <button type="button" className="cc-follow" aria-label="Zu neuesten Meldungen" onClick={followLatest}>
            {compact ? <><ControlIcon name="ArrowDownToLine" size={15}/><span>Neueste</span></> : "Zu neuesten Meldungen"}
          </button>
        ) : compact && !diagnosis && <span>{connectionFailed || !loaded ? "–" : `${visibleEntries.length} / ${entries.length}`}</span>}
        {compact && <button type="button" title="Filter zurücksetzen" aria-label="Filter zurücksetzen"
          onClick={() => { setFilters(defaultFilters); setSearchOpen(false); setAppOpen(false); followLatest(); }}>
          <ControlIcon name={diagnosis ? "Close" : "RotateCcw"} size={16}/>
        </button>}
      </div>}
      {!diagnosis && <TerminalLegend renderItem={renderLegendItem} />}
      <div
        className="cc-core-log-viewer cc-live-terminal__output"
        ref={output}
        tabIndex={0}
        onScroll={holdReadingPosition}
        onKeyDown={selectLogText}
        role="group"
        aria-label="Laufende Core- und App-Meldungen"
      >
        {compact && connectionFailed && <div className="cc-log-notice" role="status">Verbindung unterbrochen. Erneute Prüfung läuft …</div>}
        {visibleEntries.length ? visibleEntries.map((entry, index) => {
          const key = `${index}-${entry.line}`;
          const expanded = key === expandedRow;
          const applicationName = moduleNames.get(diagnosis ? applicationId(entry.moduleId, moduleNames) : entry.moduleId);
          return (
            <details className={diagnosis ? "cc-live-terminal__entry cc-issue" : "cc-live-terminal__entry"} key={key} open={expanded}>
              <summary data-terminal-tone={entry.tone} onClick={event => toggleDetails(event, key, entry, applicationName)}>
                {diagnosis ? <DiagnosticLine entry={entry} summary={liveLogSummary(entry)}
                  source={diagnosticSource(entry, applicationName)}/>
                  : compact ? <LogLine timestamp={entry.timestamp} level={entry.level} summary={liveLogSummary(entry)}/> : liveLogSummary(entry)}
              </summary>
              {expanded && <LogDetails entry={entry} entries={entries} applicationName={applicationName} />}
            </details>
          );
        }) : diagnosis && !connectionFailed ? <div className="cc-log-empty">{emptyMessage()}</div> : emptyMessage()}
      </div>
    </section>
  );

  if (!compact) return terminal;
  return (
    <CompactLog diagnosis={diagnosis} controls={controls} onSwitch={() => changeView(diagnosis)}
      pending={!loaded} failed={connectionFailed} paused={heldLines !== null}
      expanded={big} onZoom={setBig} selected={tone => filters.focus === tone}
      onFilter={tone => changeView(false, filters.focus === tone ? null : tone)}
      errors={matching.filter(e => e.tone === "error").length}
      warnings={matching.filter(e => e.tone === "warning").length}>
      {terminal}
    </CompactLog>
  );
}
