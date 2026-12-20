import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { archiveToolsError, archiveToolsOperationId, clearArchiveToolsOperation, createArchiveToolsApi } from "../../api/archiveToolsApi.js";
import "./ArchiveToolsDialog.css";

const bytes = value => value < 1024 ? `${value} B` : value < 1024 * 1024 ? `${(value / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} KB` : `${(value / 1024 / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;

/** Archive contents stay inert. Importing uses the authenticated Core API, never a container URL. */
export default function ArchiveToolsDialog({ token, ownerKey, file, onClose, onStored, onOpenStore, onDownload }) {
  const api = useMemo(() => createArchiveToolsApi(token), [token]);
  const [capability, setCapability] = useState(null);
  const [entries, setEntries] = useState([]);
  const [format, setFormat] = useState("");
  const [selected, setSelected] = useState(new Set());
  const [completed, setCompleted] = useState(new Set());
  const [loading, setLoading] = useState(true);
  const [inspected, setInspected] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  const dialog = useRef(null), controllerRef = useRef(null), mounted = useRef(false), busy = useRef(false);
  const callbacks = useRef({ onClose, onStored, onOpenStore, onDownload });
  callbacks.current = { onClose, onStored, onOpenStore, onDownload };
  const identity = useMemo(() => ({ token, ownerKey, fileId: file.id }), [token, ownerKey, file.id]);
  const identityRef = useRef(identity); identityRef.current = identity;

  useEffect(() => {
    mounted.current = true;
    const previous = document.activeElement;
    dialog.current?.querySelector("button")?.focus();
    return () => { mounted.current = false; controllerRef.current?.abort(); if (previous?.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController(); controllerRef.current?.abort(); controllerRef.current = controller;
    const current = () => mounted.current && identityRef.current === identity && !controller.signal.aborted;
    setLoading(true); setInspected(false); setError(""); setNotice("");
    void (async () => {
      try {
        const status = await api.capability({ signal: controller.signal });
        if (!current()) return;
        setCapability(status);
        if (!status.installed || !status.available) return;
        const result = await api.inspect(file.id, { signal: controller.signal });
        if (!current()) return;
        setEntries(result.entries); setFormat(result.format); setInspected(true);
        setSelected(new Set(result.entries.filter(entry => entry.type === "file").map(entry => entry.id)));
      } catch (failure) { if (current()) setError(archiveToolsError(failure)); }
      finally { if (current()) setLoading(false); }
    })();
    return () => controller.abort();
  }, [api, file.id, identity, revision]);

  function close() { controllerRef.current?.abort(); callbacks.current.onClose?.(); }
  function keydown(event) {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key !== "Tab") return;
    const controls = [...dialog.current.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')];
    if (!controls.length) return;
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  const files = entries.filter(entry => entry.type === "file");
  const remaining = files.filter(entry => !completed.has(entry.id));
  const chosen = remaining.filter(entry => selected.has(entry.id));
  const canExtract = capability?.installed && capability.available && inspected && !loading && !extracting;
  async function extract(all = false) {
    const candidates = all ? remaining : chosen;
    if (!canExtract || busy.current || !candidates.length || candidates.length > 100) return;
    busy.current = true; setExtracting(true); setError(""); setNotice("");
    const controller = new AbortController(); controllerRef.current?.abort(); controllerRef.current = controller;
    const current = () => mounted.current && identityRef.current === identity && !controller.signal.aborted;
    try {
      const result = await api.extract(file.id, { operationId: archiveToolsOperationId(ownerKey, file.id), entryIds: candidates.map(entry => entry.id) }, { signal: controller.signal });
      if (!current()) return;
      const done = new Set([...completed, ...result.completed.map(item => item.entryId)]);
      setCompleted(done);
      setSelected(new Set(result.pendingEntryIds));
      if (result.completed.length) {
        setNotice(`${result.completed.length} ${result.completed.length === 1 ? "Datei wurde" : "Dateien wurden"} in der Dokumentenablage gespeichert und automatisch einsortiert.`);
        try { await callbacks.current.onStored?.(result.completed); } catch { /* Saved files remain confirmed even if refreshing the surrounding view fails. */ }
      }
      if (!current()) return;
      if (result.pendingEntryIds.length) setError(result.error.message);
      if (files.every(entry => done.has(entry.id))) clearArchiveToolsOperation(ownerKey, file.id);
    } catch (failure) {
      if (!current()) return;
      setError(archiveToolsError(failure));
      if (failure?.code === "ARCHIVE_TOOLS_NOT_INSTALLED") setCapability({ installed: false, available: false, message: archiveToolsError(failure) });
    } finally { busy.current = false; if (current()) setExtracting(false); }
  }

  return createPortal(<div className="archive-tools-backdrop">
    <section className="archive-tools-dialog" role="dialog" aria-modal="true" aria-label="Archiv mit 7-Zip" ref={dialog} onKeyDown={keydown}>
      <header><div><h2>7-Zip</h2><p>{file.displayName || file.originalName || "Archiv"}</p></div><button type="button" onClick={close} aria-label="Archiv schließen">×</button></header>
      <div className="archive-tools-body">
        {loading && <p role="status">Archiv wird geöffnet …</p>}
        {capability && !loading && (!capability.installed || !capability.available) && <div className="archive-tools-state" role="status">
          <strong>{capability.installed ? "7-Zip ist momentan nicht verfügbar." : "7-Zip ist für dich noch nicht installiert."}</strong>
          <p>{capability.message || (capability.installed ? "Prüfe den Programmstatus im Store." : "Im Store kannst du 7-Zip für dein Benutzerkonto installieren.")}</p>
          {!capability.installed && typeof onOpenStore === "function" && <button type="button" onClick={() => { callbacks.current.onOpenStore?.(); close(); }}>7-Zip im Store installieren</button>}
          {capability.installed && <button type="button" onClick={() => setRevision(value => value + 1)}>Erneut prüfen</button>}
        </div>}
        {error && <p className="archive-tools-message is-error" role="alert">{error}</p>}
        {error && !loading && !inspected && capability?.available && <button type="button" onClick={() => setRevision(value => value + 1)}>Archiv erneut öffnen</button>}
        {notice && <p className="archive-tools-message" role="status">{notice}</p>}
        {!loading && inspected && capability?.installed && capability.available && <>
          <div className="archive-tools-summary"><span>{format.toUpperCase()} · {files.length} {files.length === 1 ? "Datei" : "Dateien"} · {bytes(files.reduce((sum, entry) => sum + entry.size, 0))}</span>
            <label><input type="checkbox" aria-label="Alle Dateien auswählen" disabled={extracting || !remaining.length} checked={Boolean(remaining.length && chosen.length === remaining.length)} onChange={event => setSelected(event.target.checked ? new Set(remaining.map(entry => entry.id)) : new Set())} />Alle Dateien auswählen</label></div>
          <div className="archive-tools-list" tabIndex={0} aria-label="Inhalt des Archivs">
            <table><thead><tr><th scope="col">Auswahl</th><th scope="col">Name</th><th scope="col">Größe</th></tr></thead><tbody>
              {entries.map(entry => <tr key={entry.id}><td>{entry.type === "file" ? <input type="checkbox" aria-label={`${entry.path} auswählen`} disabled={extracting || completed.has(entry.id)} checked={selected.has(entry.id) && !completed.has(entry.id)} onChange={event => setSelected(current => { const next = new Set(current); if (event.target.checked) next.add(entry.id); else next.delete(entry.id); return next; })} /> : <span aria-label="Ordner">📁</span>}</td>
                <td>{entry.path}{completed.has(entry.id) && <small>Gespeichert</small>}</td><td>{entry.type === "file" ? bytes(entry.size) : "—"}</td></tr>)}
            </tbody></table>
            {!entries.length && <p>Dieses Archiv ist leer.</p>}
          </div>
          <p className="archive-tools-note">Die Dateien werden in deine Dokumentenablage übernommen und automatisch einsortiert. Das Originalarchiv bleibt erhalten.</p>
          {chosen.length > 100 && <p className="archive-tools-message" role="status">Wähle höchstens 100 Dateien für einen Vorgang aus.</p>}
        </>}
      </div>
      <footer>
        {typeof onDownload === "function" && <button type="button" className="is-secondary" disabled={extracting} onClick={() => callbacks.current.onDownload?.(file)}>Archiv herunterladen</button>}
        <button type="button" disabled={!canExtract || !chosen.length || chosen.length > 100} onClick={() => void extract(false)}>{extracting ? "Wird entpackt …" : "Auswahl entpacken"}</button>
        <button type="button" disabled={!canExtract || !remaining.length || remaining.length > 100} onClick={() => void extract(true)}>Alles entpacken</button>
      </footer>
    </section>
  </div>, document.body);
}
