import { useEffect, useMemo, useRef, useState } from "react";
import { createLocalFolderApi, localFolderError, localFolderSupport } from "../../api/localFolderApi.js";

export default function MemberLocalFolderConnectionForm({ ownerKey, sessionKey, kind = "app", onConnected, onImport }) {
  const api = useMemo(() => createLocalFolderApi({ ownerKey, sessionKey }), [ownerKey, sessionKey]);
  const [name, setName] = useState(""), [readOnly, setReadOnly] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const latch = useRef(false), controller = useRef(null), support = localFolderSupport(), available = support.available;
  useEffect(() => { controller.current = new AbortController(); return () => controller.current.abort(); }, [api]);
  async function select(storage = "device") {
    if (latch.current) return; latch.current = true; setBusy(true); setError("");
    const signal = controller.current.signal;
    try { const connection = await api.select({ name, kind, readOnly, storage, signal }); if (!signal.aborted) onConnected?.(connection); }
    catch (failure) { if (!signal.aborted && failure?.name !== "AbortError") setError(localFolderError(failure)); }
    finally { latch.current = false; if (!signal.aborted) setBusy(false); }
  }
  return <section className="member-connection-form" aria-label={kind === "icloud" ? "iCloud-Ordner auf diesem Gerät" : "Ordner auf diesem Gerät"}>
    <p>{kind === "icloud" ? "Wähle einen auf diesem Gerät synchronisierten iCloud-Ordner im Systemdialog. Eine Anmeldung bei Apple wird hier nicht abgefragt." : "Wähle einen Ordner auf diesem Gerät im Systemdialog."}</p>
    <p>Die Freigabe gilt für diese Bonni-Anmeldung und wird nach dem Abmelden verworfen. Dateien bleiben auf deinem Gerät.</p>
    {available ? <><label>Name (optional)<input maxLength={100} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></label>
      <label><input type="checkbox" checked={readOnly} disabled={busy} onChange={event => setReadOnly(event.target.checked)} />Nur lesen</label>
      <button type="button" className="member-connection-primary" disabled={busy} onClick={() => select("device")}>{busy ? "Ordner wird freigegeben …" : "Ordner auswählen"}</button></>
      : <><p role="status">Dieser Browser unterstützt keine direkt bedienbare Geräteordner-Verbindung. Für dauerhaften Dateizugriff ist eine passende Browser- oder native Geräteanbindung nötig.</p>
        <button type="button" className="member-connection-primary" disabled={!onImport} onClick={() => onImport?.()}>Dateien in Bonni hochladen</button></>}
    {kind === "app" && support.browserFolder && <div><p>Alternativ: ein eigener App-Ordner nur in diesem Browser, getrennt für dein Bonni-Konto. Er ist kein iCloud- oder Betriebssystemordner.</p>
      <button type="button" className="member-connection-primary" disabled={busy} onClick={() => select("browser")}>App-Ordner in diesem Browser öffnen</button></div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
