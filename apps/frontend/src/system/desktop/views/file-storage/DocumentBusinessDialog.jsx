import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createDocumentArchiveApi } from "../../api/documentArchiveApi.js";
import { inspectDocument, recognitionNotice, RecognitionProgress } from "./ArchiveRecognition.jsx";
import "./DocumentBusinessDialog.css";

export const archiveKinds = { TILL: "Kassenbon", INVOICE: "Rechnung", CONTRACT: "Vertrag" };
export function archiveAccess(settings) {
  const targets = [settings.stueberl && "Stüberl", settings.kontor && "Kontor"].filter(Boolean);
  return targets.length ? "Freigegeben für " + targets.join(" und ") : "Nur für dich";
}

/** Edits only the classification and read grants of the original in the Core archive. */
export default function DocumentBusinessDialog({ token, file, onClose, onUpdated }) {
  const dialog = useRef(null);
  const request = useRef(null);
  const initial = file.business;
  const [kind, setKind] = useState(initial.kind);
  const [stueberl, setStueberl] = useState(initial.stueberl);
  const [kontor, setKontor] = useState(initial.kontor);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [started, setStarted] = useState(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const changed = initial.kind !== kind || initial.stueberl !== stueberl || initial.kontor !== kontor;
  const wasShared = initial.stueberl || initial.kontor;
  const sharing = stueberl || kontor;
  const action = !sharing && wasShared ? "Freigabe beenden" : sharing && !wasShared ? "Jetzt freigeben" : "Speichern";

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => { request.current?.abort(); node.close(); };
  }, []);

  const canCheck = initial.revision === 0 && !changed && !wasShared;
  function cancel() {
    if (busy && !checking) return;
    request.current?.abort();
    onClose();
  }
  async function analyze() {
    if (!canCheck || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setChecking(true);
    setError("");
    setNotice("");
    const current = () => !controller.signal.aborted && request.current === controller;
    const result = await inspectDocument({ token, file, signal: controller.signal, onProgress: () => {
      if (current()) setStarted(Date.now());
    } }).catch(() => ({ outcome: "failed" }));
    if (!current()) return;
    if (result.outcome === "classified" || result.outcome === "stale") {
      onUpdated(result.outcome === "classified" ? result : null);
      return;
    }
    request.current = null;
    setBusy(false);
    setChecking(false);
    setStarted(null);
    setNotice(recognitionNotice(result));
  }

  async function save(event) {
    event.preventDefault();
    if (request.current || !changed || (!kind && sharing)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const result = await createDocumentArchiveApi(token).updateBusiness(file.id,
        { kind, revision: initial.revision, stueberl, kontor }, { signal: controller.signal });
      if (!controller.signal.aborted) onUpdated(result);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if ([401, 403, 404, 409].includes(failure.status) || failure.code === "DOCUMENT_ARCHIVE_RESPONSE_INVALID") {
        onUpdated(null);
        return;
      }
      request.current = null;
      setBusy(false);
      setError("Speichern konnte nicht bestätigt werden. Bitte prüfe die Freigabe erneut.");
    }
  }

  return createPortal(<dialog className="archive-business-dialog" ref={dialog} aria-label="Dokumentart und Freigabe"
    onCancel={event => { event.preventDefault(); cancel(); }}
    onKeyDown={event => { if (event.key === "Escape") event.stopPropagation(); }}>
    <form onSubmit={save}>
      <header><h2>Dokumentart und Freigabe</h2>
        <p>{file.displayName || file.originalName}</p>
        {file.originalName && file.originalName !== file.displayName && <small>{file.originalName}</small>}
      </header>
      <label className="archive-business-kind">Dokumentart
        <select value={kind ?? ""} disabled={busy} onChange={event => {
          const value = event.target.value || null;
          setKind(value);
          setNotice("");
          if (!value) { setStueberl(false); setKontor(false); }
        }}>
          <option value="">Keine Zuordnung</option>
          {Object.entries(archiveKinds).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      {initial.suggested && initial.kind && initial.kind === kind && <p>Bonni hat die Dokumentart anhand des Dateinamens vorgeschlagen.</p>}
      {initial.source === "helper" && initial.kind === kind && <p>Bonni Helfer hat die Dokumentart anhand des Inhalts zugeordnet.</p>}
      {canCheck && <div className="archive-recognition">
        {checking ? <p role="status">{started ? <RecognitionProgress started={started} /> : "Prüfung wird vorbereitet …"}</p> :
          <><span role="status">{notice || "Bonni Helfer kann die Datei automatisch einsortieren."}</span>
            <button type="button" disabled={busy} onClick={analyze}>Inhalt prüfen</button></>}
      </div>}
      <fieldset disabled={!kind || busy}>
        <legend>Wer darf das Original lesen?</legend>
        <label><input type="checkbox" checked={stueberl} onChange={event => setStueberl(event.target.checked)} />
          <span>Stüberl · Auslagenprüfung</span></label>
        <label><input type="checkbox" checked={kontor} onChange={event => setKontor(event.target.checked)} />
          <span>Kontor · Manager</span></label>
      </fieldset>
      {!kind && !notice && !checking && <p>Wähle für eine Freigabe zuerst eine Dokumentart aus.</p>}
      <p>{sharing ? "Alle mit der gewählten Rolle sehen deinen Namen und dürfen die Datei herunterladen." :
        wasShared ? "Nach dem Speichern ist die Datei wieder privat." : "Die Datei bleibt privat, solange du keine Rolle auswählst."}
        {" "}Eine Freigabe löst keine Erstattung aus.</p>
      {(sharing || wasShared) && <p>Zum Widerrufen entfernst du den Haken und speicherst. Bereits heruntergeladene Kopien bleiben beim Empfänger.</p>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" disabled={busy && !checking} onClick={cancel}>Abbrechen</button>
        <button type="submit" disabled={!changed || busy}>{busy && !checking ? "Wird gespeichert …" : action}</button>
      </footer>
    </form>
  </dialog>, document.body);
}
