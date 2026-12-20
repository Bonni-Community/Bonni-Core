import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createDesktopProgramsApi, desktopProgramError, openDesktopArchiveTools, startDesktopProgram } from "./desktopProgramsApi.js";
import "./DesktopStorePanel.css";

const RUNNING = new Set(["running", "ready"]);
const CHANGING = new Set(["starting", "stopping", "pending"]);
const normalizeView = value => ["installed", "mine"].includes(value) ? "installed" : value === "updates" ? "updates" : "catalog";

function ProgramIcon({ program }) {
  return <svg viewBox="0 0 40 40" aria-hidden="true" className={`desktop-store-icon${program.id === "thunderbird" ? " is-mail" : ""}`}>
    {program.id === "thunderbird" ? <><circle cx="20" cy="20" r="17" fill="#258ac5" /><path d="M6 22c1 10 16 16 26 6-7 2-12-1-15-6-4-7-2-12 1-15C8 8 4 15 6 22Z" fill="#58b8ed" /><rect x="12" y="14" width="20" height="15" rx="2" fill="#ecf6ff" /><path d="m13 16 9 7 9-7" fill="none" stroke="#2487bd" strokeWidth="1.7" /></>
      : program.kind === "archive-tool" ? <g fill="none" stroke="currentColor" strokeWidth="2"><path d="M10 4h15l6 7v25H10zM25 4v8h6M19 5v4m0 3v4m0 3v4m0 3v5" /><rect x="16" y="27" width="6" height="5" rx="1" /></g>
        : <g fill="none" stroke="currentColor" strokeWidth="2"><rect x="5" y="5" width="30" height="30" rx="5" /><path d="M5 14h30M12 9h1m5 0h1M12 21h6v7h-6zM24 21h5m-5 6h5" /></g>}
  </svg>;
}

function ProgramConfirmation({ confirmation, pending, onCancel, onConfirm }) {
  const dialog = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.querySelector("button")?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  function keydown(event) {
    if (event.key === "Escape") { event.stopPropagation(); if (!pending) onCancel(); }
    if (event.key !== "Tab") return;
    const buttons = [...dialog.current.querySelectorAll("button:not(:disabled)")];
    if (!buttons.length) { event.preventDefault(); dialog.current.focus(); return; }
    if (event.shiftKey && document.activeElement === buttons[0]) { event.preventDefault(); buttons.at(-1).focus(); }
    else if (!event.shiftKey && document.activeElement === buttons.at(-1)) { event.preventDefault(); buttons[0].focus(); }
  }
  return <div className="desktop-store-confirm-backdrop"><div ref={dialog} tabIndex={-1}
    className="desktop-store-confirm" role="alertdialog" aria-modal="true"
    aria-label={confirmation.kind === "stop" ? "Programm beenden" : "Programm entfernen"} onKeyDown={keydown}>
    <strong>{confirmation.program.title} {confirmation.kind === "stop" ? "beenden?" : "entfernen?"}</strong>
    <p>{confirmation.kind === "stop" ? "Speichere zuvor offene Nachrichten und Entwürfe. Die Sitzung wird anschließend geordnet beendet." : confirmation.program.kind === "archive-tool" ? "Die Dateien in deiner Ablage bleiben erhalten." : "Dein persönliches Profil bleibt gespeichert."}</p>
    <div><button type="button" disabled={Boolean(pending)} onClick={onCancel}>Abbrechen</button><button type="button" disabled={Boolean(pending)} onClick={onConfirm}>{pending ? "Bitte warten …" : confirmation.kind === "stop" ? "Programm beenden" : "Programm entfernen"}</button></div>
  </div></div>;
}

/** Content only: its owner supplies the shared desktop window frame. */
export default function DesktopStorePanel({ token, onOpenProgram, onOpenArchiveTools, initialView = "catalog",
  onInstalledProgramsChange, onApplicationsChange }) {
  const [view, setView] = useState(() => normalizeView(initialView));
  const [snapshot, setSnapshot] = useState({ token: null, overview: null });
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState(null);
  const api = useMemo(() => createDesktopProgramsApi(token), [token]);
  const identity = useRef(token);
  identity.current = token;
  const mounted = useRef(false);
  const generation = useRef(0);
  const loadController = useRef(null);
  const mutationController = useRef(null);
  const operation = useRef(null);
  const callbacks = useRef({ onOpenProgram, onOpenArchiveTools, onInstalledProgramsChange, onApplicationsChange });
  callbacks.current = { onOpenProgram, onOpenArchiveTools, onInstalledProgramsChange, onApplicationsChange };
  const overview = snapshot.token === token ? snapshot.overview : null;
  const confirmation = confirm?.token === token ? confirm : null;

  useEffect(() => { setView(normalizeView(initialView)); }, [initialView]);

  const load = useCallback(async () => {
    const request = ++generation.current;
    loadController.current?.abort();
    const controller = new AbortController(); loadController.current = controller;
    if (!token) { setSnapshot({ token: null, overview: null }); setLoading(false); return; }
    setLoading(true);
    try {
      const next = await api.overview({ signal: controller.signal });
      if (mounted.current && !controller.signal.aborted && request === generation.current && identity.current === token) {
        setSnapshot({ token, overview: next }); setError("");
      }
    } catch (failure) {
      if (mounted.current && !controller.signal.aborted && request === generation.current && identity.current === token) {
        setSnapshot({ token, overview: null }); setError(desktopProgramError(failure));
      }
    } finally {
      if (mounted.current && request === generation.current && identity.current === token) setLoading(false);
    }
  }, [api, token]);

  useEffect(() => {
    mounted.current = true; setSnapshot({ token, overview: null }); setConfirm(null);
    setError(""); setNotice(""); setPending(""); operation.current = null;
    void load();
    return () => { mounted.current = false; generation.current++; loadController.current?.abort(); mutationController.current?.abort(); };
  }, [load, token]);

  async function mutate(kind, program) {
    if (operation.current || !token || !overview) return;
    const controller = new AbortController(); mutationController.current = controller;
    const current = { token, controller }; operation.current = current;
    const valid = () => mounted.current && !controller.signal.aborted && identity.current === token && operation.current === current;
    setPending(`${kind}:${program.id}`); setError(""); setNotice("");
    try {
      if (kind === "open") {
        if (program.kind === "archive-tool") {
          const currentProgram = await openDesktopArchiveTools(token, { signal: controller.signal });
          if (valid()) {
            if (typeof callbacks.current.onOpenArchiveTools !== "function") throw new Error("Native tool unavailable");
            if (await callbacks.current.onOpenArchiveTools(currentProgram) === false) throw new Error("Native tool unavailable");
          }
        } else {
          const url = await startDesktopProgram(token, program.id, { signal: controller.signal });
          if (valid()) {
            if (typeof callbacks.current.onOpenProgram !== "function") throw new Error("Viewer unavailable");
            const opened = await callbacks.current.onOpenProgram(url, { id: program.id, title: program.name });
            if (opened === false) throw new Error("Viewer unavailable");
          }
        }
      } else if (kind === "install") await api.install(program.id, { signal: controller.signal });
      else if (kind === "update") await api.update(program.id, { signal: controller.signal });
      else if (kind === "stop") await api.stop(program.session.id, { signal: controller.signal });
      else if (kind === "remove") await api.remove(program.id, { signal: controller.signal });
      if (!valid()) return;
      setConfirm(null);
      if (kind !== "open") setNotice(({ install: "Das Programm wurde deiner Auswahl hinzugefügt.",
        update: "Das Programm wurde aktualisiert.", stop: "Die Programmsitzung wurde beendet.",
        remove: "Das Programm wurde aus deiner Auswahl entfernt. Das persönliche Profil bleibt gespeichert." })[kind]);
      const changed = callbacks.current.onInstalledProgramsChange || callbacks.current.onApplicationsChange;
      changed?.();
      await load();
    } catch (failure) { if (valid()) setError(desktopProgramError(failure)); }
    finally {
      if (valid()) { setPending(""); operation.current = null; mutationController.current = null; }
    }
  }

  const programs = overview?.catalog || [];
  const installed = programs.filter(program => program.installed);
  const updates = installed.filter(program => program.updateAvailable);
  const candidates = view === "installed" ? installed : view === "updates" ? updates : programs;
  const search = query.trim().toLocaleLowerCase("de");
  const visible = candidates.filter(program => `${program.title} ${program.description}`.toLocaleLowerCase("de").includes(search));
  const ready = overview?.runtime.ready === true;
  return <section className="desktop-store" aria-label="Store">
    <nav className="desktop-store-tabs" aria-label="Store-Bereiche" aria-hidden={Boolean(confirmation) || undefined}>
      <button type="button" className={view === "catalog" ? "is-current" : ""} aria-pressed={view === "catalog"} onClick={() => setView("catalog")}>Software installieren</button>
      <button type="button" className={view === "installed" ? "is-current" : ""} aria-pressed={view === "installed"} onClick={() => setView("installed")}>Meine Programme</button>
      <button type="button" className={view === "updates" ? "is-current" : ""} aria-pressed={view === "updates"} onClick={() => setView("updates")}>Aktualisierungen{overview?.updatesSupported && updates.length > 0 ? ` (${updates.length})` : ""}</button>
    </nav>
    <div className="desktop-store-toolbar" aria-hidden={Boolean(confirmation) || undefined}>
      <label><span className="sr-only">Programme suchen</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Programme suchen" aria-label="Programme suchen" /></label>
      <button type="button" disabled={Boolean(pending) || loading || !token} onClick={() => void load()}>{view === "updates" ? "Nach Aktualisierungen suchen" : "Liste aktualisieren"}</button>
    </div>
    <div className="desktop-store-content" aria-hidden={Boolean(confirmation) || undefined}>
      {!token && <p role="status">Bitte melde dich erneut an.</p>}
      {error && <p className="desktop-store-message is-error" role="alert">{error}</p>}
      {notice && <p className="desktop-store-message" role="status">{notice}</p>}
      {loading && !overview && <p role="status">Programme werden geladen …</p>}
      {overview && <>
        {!ready && !programs.some(program => program.kind === "archive-tool" && program.runtimeReady) && <p className="desktop-store-message" role="status">{overview.runtime.message || "Die Programmlaufzeit ist noch nicht verfügbar."}</p>}
        {view === "updates" && !overview.updatesSupported ? <p className="desktop-store-empty" role="status">Softwareaktualisierungen sind für diese Programmverwaltung noch nicht verfügbar.</p>
          : !visible.length ? <p className="desktop-store-empty" role="status">{search ? "Keine passenden Programme gefunden." : view === "updates" ? "Deine Programme sind aktuell." : view === "installed" ? "Du hast noch keine Programme installiert." : "Es sind derzeit keine Programme freigegeben."}</p>
            : <div className="desktop-store-grid">{visible.map(program => {
              const running = RUNNING.has(program.session?.status), changing = CHANGING.has(program.session?.status);
              const activeSession = program.session?.active === true;
              const unknownSession = Boolean(program.session && program.session.active == null);
              const native = program.kind === "archive-tool", programReady = native ? program.runtimeReady : ready;
              const hasOpenAction = typeof (native ? onOpenArchiveTools : onOpenProgram) === "function";
              const canOpen = program.installed && program.verified && programReady && hasOpenAction
                && (native ? !program.updateAvailable : !changing && (!running || program.session.viewerReady)
                  && (!program.session || running || program.session.active === false) && (running || !program.updateAvailable));
              return <article className="desktop-store-card" key={program.id} aria-label={program.title}>
                <ProgramIcon program={program} /><div className="desktop-store-card-copy"><h3>{program.title}</h3><p>{program.description}</p>
                  {program.version && <span>Version {program.version}</span>}
                  {view === "updates" && <p>{program.installedVersion ? `Installiert: ${program.installedVersion}` : "Die installierte Version ist noch nicht erfasst."}</p>}
                  {program.installed && <span className="desktop-store-state">{running ? "Läuft" : changing ? "Wird vorbereitet …" : activeSession ? "Sitzung aktiv" : unknownSession ? "Sitzungsstatus unklar" : "Installiert"}</span>}
                  {!program.verified && <p className="desktop-store-hint">{program.blockReason || "Dieses Programm ist noch nicht freigegeben."}</p>}
                  {program.installed && !running && !changing && program.updateAvailable && view !== "updates" && <p className="desktop-store-hint">Aktualisiere das Programm zuerst unter „Aktualisierungen“.</p>}
                  {running && !program.session.viewerReady && <p className="desktop-store-hint">Die Programmoberfläche wird vorbereitet. Aktualisiere die Liste gleich erneut.</p>}
                  {activeSession && !running && !changing && <p className="desktop-store-hint">Beende die aktive Sitzung, bevor du das Programm erneut startest oder aktualisierst.</p>}
                  {unknownSession && <p className="desktop-store-hint">Der Sitzungsstatus ist unklar. Beende die Sitzung, bevor du das Programm erneut startest.</p>}
                  {program.installed && programReady && !hasOpenAction && <p className="desktop-store-hint">Das Öffnen von Programmen ist hier noch nicht verfügbar.</p>}
                  {view === "updates" && !program.canUpdate && <p className="desktop-store-hint">{program.updateBlockReason || (activeSession || changing ? "Beende das Programm vor der Aktualisierung." : "Eine Aktualisierung ist derzeit nicht möglich.")}</p>}
                  <div className="desktop-store-actions">
                    {view === "updates" ? <><button type="button" className="is-primary" disabled={Boolean(pending) || !program.canUpdate} onClick={() => void mutate("update", program)}>{pending === `update:${program.id}` ? "Wird aktualisiert …" : "Software aktualisieren"}</button>
                      {(activeSession || unknownSession) && <button type="button" disabled={Boolean(pending)} onClick={() => setConfirm({ token, kind: "stop", program })}>Beenden</button>}</>
                      : !program.installed ? <button type="button" className="is-primary" disabled={Boolean(pending) || !program.verified || !programReady} onClick={() => void mutate("install", program)}>{pending === `install:${program.id}` ? "Wird installiert …" : "Für mich installieren"}</button>
                        : <>
                          <button type="button" className="is-primary" disabled={Boolean(pending) || !canOpen} onClick={() => void mutate("open", program)}>{pending === `open:${program.id}` ? "Wird geöffnet …" : native || running ? "Öffnen" : "Starten"}</button>
                          {(activeSession || unknownSession) && <button type="button" disabled={Boolean(pending)} onClick={() => setConfirm({ token, kind: "stop", program })}>Beenden</button>}
                          {!activeSession && !unknownSession && !changing && <button type="button" disabled={Boolean(pending)} onClick={() => setConfirm({ token, kind: "remove", program })}>Entfernen</button>}
                        </>}
                  </div>
                </div>
              </article>;
            })}</div>}
      </>}
    </div>
    {confirmation && <ProgramConfirmation confirmation={confirmation} pending={pending} onCancel={() => setConfirm(null)} onConfirm={() => void mutate(confirmation.kind, confirmation.program)} />}
  </section>;
}
