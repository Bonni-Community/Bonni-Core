import { useEffect, useMemo, useRef, useState } from "react";
import { createUsbConnectionsApi, usbConnectionError } from "../../api/usbConnectionsApi.js";
import "./MemberUsbConnectionForm.css";

export default function MemberUsbConnectionForm({ token, onConnected, onChanged }) {
  const api = useMemo(() => createUsbConnectionsApi(token), [token]);
  const [snapshot, setSnapshot] = useState({ token: null, volumes: [], configured: false });
  const [name, setName] = useState("USB-Laufwerk"), [volumeId, setVolumeId] = useState(""), [readOnly, setReadOnly] = useState(false);
  const [pending, setPending] = useState(""), [error, setError] = useState(""), [notice, setNotice] = useState(""), [checked, setChecked] = useState("");
  const mounted = useRef(false), identity = useRef(token), active = useRef(null), loadController = useRef(null), busy = useRef(false), form = useRef(null);
  const callbacks = useRef({ onConnected, onChanged }); callbacks.current = { onConnected, onChanged }; identity.current = token;
  const volumes = snapshot.token === token ? snapshot.volumes : [], selected = volumes.find(item => item.id === volumeId);
  const config = { name, volumeId, readOnly: Boolean(readOnly || selected?.readOnly) }, fingerprint = JSON.stringify(config);
  async function load() {
    loadController.current?.abort(); const controller = new AbortController(); loadController.current = controller; setPending("load"); setError(""); setVolumeId(""); setChecked(""); setNotice("");
    try { const value = await api.volumes({ signal: controller.signal });
      if (!mounted.current || identity.current !== token || controller.signal.aborted) return;
      setSnapshot({ token, ...value }); setVolumeId(""); setChecked("");
    } catch (failure) { if (mounted.current && identity.current === token && !controller.signal.aborted) setError(usbConnectionError(failure)); }
    finally { if (mounted.current && identity.current === token && !controller.signal.aborted) setPending(""); }
  }
  useEffect(() => {
    mounted.current = true; setName("USB-Laufwerk"); setVolumeId(""); setReadOnly(false); setChecked(""); setError(""); setNotice(""); setSnapshot({ token, volumes: [], configured: false }); busy.current = false; void load();
    return () => { mounted.current = false; loadController.current?.abort(); active.current?.abort(); };
  }, [api, token]);
  function change(update) { update(); setChecked(""); setError(""); setNotice(""); }
  async function run(kind) {
    if (busy.current || pending || !selected?.available || !form.current?.reportValidity() || kind === "save" && checked !== fingerprint) return;
    const controller = new AbortController(); active.current = controller; busy.current = true; setPending(kind); setError(""); setNotice("");
    try {
      const result = await (kind === "save" ? api.create(config, { signal: controller.signal }) : api.test(config, { signal: controller.signal }));
      if (!mounted.current || identity.current !== token || controller.signal.aborted || active.current !== controller) return;
      if (kind === "test") { setChecked(fingerprint); setNotice("Das USB-Laufwerk wurde erfolgreich geprüft. Du kannst die Verbindung jetzt speichern."); }
      else {
        setChecked(""); setNotice("Die USB-Verbindung wurde gespeichert.");
        try { await (callbacks.current.onConnected || callbacks.current.onChanged)?.(result); }
        catch { if (mounted.current && identity.current === token) setError("Die Verbindung wurde gespeichert, aber die Ansicht konnte nicht aktualisiert werden."); }
      }
    } catch (failure) { if (mounted.current && identity.current === token && !controller.signal.aborted) { setChecked(""); setError(usbConnectionError(failure)); } }
    finally { if (mounted.current && identity.current === token && active.current === controller) { active.current = null; busy.current = false; setPending(""); } }
  }
  return <section className="member-usb-form" aria-label="USB-Laufwerk am Bonni-Server verbinden">
    <p>Wähle ein USB-Laufwerk, das am Bonni-Server oder NAS angeschlossen und für dich freigegeben ist.</p>
    {pending === "load" && <p role="status">Freigegebene USB-Laufwerke werden geladen …</p>}
    {error && <p className="member-usb-status is-error" role="alert">{error}</p>}{notice && <p className="member-usb-status" role="status">{notice}</p>}
    {!pending && !volumes.length && !error && <p className="member-usb-status" role="status">Noch kein USB-Laufwerk freigegeben. Bitte wende dich an einen Systemadministrator.</p>}
    <button type="button" disabled={Boolean(pending)} onClick={() => void load()}>Laufwerke erneut laden</button>
    {volumes.length > 0 && <form ref={form} onSubmit={event => { event.preventDefault(); void run("test"); }}>
      <label>Name<input name="usb-connection-name" required maxLength={100} value={name} disabled={Boolean(pending)} onChange={event => change(() => setName(event.target.value))} /></label>
      <label>Freigegebenes USB-Laufwerk<select name="usb-volume" aria-label="Freigegebenes USB-Laufwerk" value={volumeId} required disabled={Boolean(pending)} onChange={event => change(() => setVolumeId(event.target.value))}>
        <option value="">USB-Laufwerk auswählen</option>{volumes.map(volume => <option key={volume.id} value={volume.id} disabled={!volume.available}>{volume.label}{!volume.available ? " · Nicht verfügbar" : volume.readOnly ? " · Nur lesen" : ""}</option>)}
      </select></label>
      <label className="member-usb-readonly"><input type="checkbox" checked={config.readOnly} disabled={Boolean(pending) || selected?.readOnly} onChange={event => change(() => setReadOnly(event.target.checked))} />Nur lesend verwenden</label>
      <div className="member-usb-actions"><button type="submit" disabled={Boolean(pending) || !selected?.available}>{pending === "test" ? "Verbindung wird geprüft …" : "Verbindung testen"}</button>
        <button type="button" className="is-primary" disabled={Boolean(pending) || checked !== fingerprint || !selected?.available} onClick={() => void run("save")}>{pending === "save" ? "Verbindung wird gespeichert …" : "Verbindung speichern"}</button></div>
    </form>}
  </section>;
}
