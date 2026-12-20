import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createSmbConnectionsApi, smbConnectionError } from "../../api/smbConnectionsApi.js";
import "./MemberSmbConnectionForm.css";

const emptyConfig = () => ({ name: "", server: "", share: "", username: "", password: "", domain: "",
  mode: "auto", port: 445, protocol: "auto", folder: "", protection: "sign", readOnly: false });

/** Credentials stay in this mounted form and travel only through Core's API. */
export default function MemberSmbConnectionForm({ token, onConnected, onChanged, onCancel }) {
  const [snapshot, setSnapshot] = useState(() => ({ token, config: emptyConfig() }));
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [tested, setTested] = useState(false);
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState("");
  const api = useMemo(() => createSmbConnectionsApi(token), [token]);
  const mounted = useRef(false), identity = useRef(token), operation = useRef(null), version = useRef(0);
  const callbacks = useRef({ onConnected, onChanged });
  callbacks.current = { onConnected, onChanged }; identity.current = token;
  const inputs = useRef(null), password = useRef(null), manualPort = useRef(null);
  const manualId = useId();
  const config = snapshot.token === token ? snapshot.config : emptyConfig();
  const manual = config.mode === "manual";

  useEffect(() => {
    const secretField = password.current;
    mounted.current = true; version.current++; operation.current?.controller.abort(); operation.current = null;
    if (password.current) password.current.value = "";
    setSnapshot({ token, config: emptyConfig() }); setTested(false); setSaved(false); setError(""); setNotice(""); setPending("");
    return () => {
      mounted.current = false; version.current++;
      operation.current?.controller.abort(); operation.current = null;
      if (secretField) secretField.value = "";
    };
  }, [token]);

  function change(key, value) {
    if (operation.current) return;
    version.current++; setTested(false); setSaved(false); setError(""); setNotice("");
    setSnapshot(current => ({ token, config: { ...(current.token === token ? current.config : emptyConfig()), [key]: value } }));
  }
  function selectManual() { change("mode", "manual"); window.requestAnimationFrame(() => manualPort.current?.focus()); }

  async function run(kind) {
    if (operation.current || !token || kind === "save" && !tested) return;
    if (!inputs.current?.reportValidity()) return;
    const controller = new AbortController(), current = { controller, token, version: version.current };
    operation.current = current; setPending(kind); setError(""); setNotice("");
    const valid = () => mounted.current && !controller.signal.aborted && identity.current === token
      && operation.current === current && current.version === version.current;
    try {
      if (kind === "test") {
        await api.test(config, { signal: controller.signal });
        if (!valid()) return;
        setTested(true); setNotice("Verbindung erfolgreich geprüft. Du kannst sie jetzt speichern.");
      } else {
        const connection = await api.create(config, { signal: controller.signal });
        if (!valid()) return;
        // Clear the secret before publishing the public connection to the host.
        setSnapshot(value => ({ token, config: { ...value.config, password: "" } }));
        if (password.current) password.current.value = "";
        setTested(false); setSaved(true); setNotice("Die Verbindung wurde gespeichert.");
        const callback = callbacks.current.onConnected || callbacks.current.onChanged;
        try { await callback?.(connection); }
        catch { if (mounted.current && identity.current === token) setError("Die Verbindung wurde gespeichert, aber die Ansicht konnte nicht aktualisiert werden."); }
      }
    } catch (failure) {
      if (!valid()) return;
      setTested(false); setError(smbConnectionError(failure));
      if (config.mode === "auto") {
        setSnapshot(value => ({ token, config: { ...value.config, mode: "manual" } }));
        window.requestAnimationFrame(() => manualPort.current?.focus());
      }
    } finally {
      if (mounted.current && identity.current === token && operation.current === current) {
        setPending(""); operation.current = null;
      }
    }
  }

  return <form ref={inputs} className="member-smb-form" autoComplete="off" aria-label="SMB-Verbindung einrichten"
    aria-busy={Boolean(pending)} onSubmit={event => { event.preventDefault(); void run("test"); }}>
    <p className="member-smb-intro">Verbinde eine vorhandene SMB-Freigabe deines Computers oder Netzwerks. Dabei wird kein Samba-Server installiert.</p>
    <div className="member-smb-mode">
      <span>{manual ? "Manuelle Einrichtung" : "Automatische Einrichtung"}</span>
      <button type="button" aria-expanded={manual} aria-controls={manualId} disabled={Boolean(pending)} onClick={selectManual}>Manuell einstellen</button>
      {manual && <button type="button" disabled={Boolean(pending)} onClick={() => change("mode", "auto")}>Automatisch versuchen</button>}
    </div>
    {!manual && <p className="member-smb-hint">Bonni prüft die Verbindung mit den gewählten Einstellungen. Es werden keine Geräte im Netzwerk gesucht.</p>}
    <div className="member-smb-fields">
      <label>Name<input name="smb-name" required value={config.name} disabled={Boolean(pending)}
        placeholder="Meine Netzwerkfestplatte" onChange={event => change("name", event.target.value)} /></label>
      <label>Server<input name="smb-server" required value={config.server} disabled={Boolean(pending)} autoCapitalize="none" spellCheck={false}
        placeholder="nas.beispiel.de oder 192.168.1.20" onChange={event => change("server", event.target.value)} /></label>
      <label>Freigabe<input name="smb-share" required value={config.share} disabled={Boolean(pending)} autoCapitalize="none" spellCheck={false}
        placeholder="Dokumente" onChange={event => change("share", event.target.value)} /></label>
      <label>Benutzername<input name="smb-username" required value={config.username} disabled={Boolean(pending)} autoCapitalize="none" spellCheck={false}
        autoComplete="off" onChange={event => change("username", event.target.value)} /></label>
      <label className="member-smb-password">Passwort<input ref={password} name="smb-password" type="password" required value={config.password} disabled={Boolean(pending)}
        autoComplete="new-password" onChange={event => change("password", event.target.value)} /></label>
    </div>
    {manual && <fieldset id={manualId} className="member-smb-advanced">
      <legend>Manuelle Einstellungen</legend>
      <div className="member-smb-fields">
        <label>Port<input ref={manualPort} name="smb-port" type="number" min="1" max="65535" required value={config.port} disabled={Boolean(pending)}
          onChange={event => change("port", event.target.value)} /></label>
        <label>Domäne (optional)<input name="smb-domain" value={config.domain} disabled={Boolean(pending)} autoCapitalize="none" spellCheck={false}
          onChange={event => change("domain", event.target.value)} /></label>
        <label>Unterordner (optional)<input name="smb-folder" value={config.folder} disabled={Boolean(pending)} spellCheck={false} placeholder="Belege/2026"
          onChange={event => change("folder", event.target.value)} /></label>
        <label>SMB-Version<select name="smb-protocol" value={config.protocol} disabled={Boolean(pending)} onChange={event => change("protocol", event.target.value)}>
          <option value="auto">SMB 2 oder SMB 3 automatisch</option><option value="smb2">SMB 2</option><option value="smb3">SMB 3</option>
        </select></label>
        <label>Verbindungsschutz<select name="smb-protection" value={config.protection} disabled={Boolean(pending)} onChange={event => change("protection", event.target.value)}>
          <option value="sign">Signierung erforderlich</option><option value="encrypt">Verschlüsselung erforderlich</option>
        </select></label>
      </div>
    </fieldset>}
    <label className="member-smb-readonly"><input type="checkbox" checked={config.readOnly} disabled={Boolean(pending)} onChange={event => change("readOnly", event.target.checked)} />Nur lesend verwenden</label>
    {error && <p className="member-smb-status is-error" role="alert">{error}</p>}
    {notice && <p className="member-smb-status" role="status">{notice}</p>}
    {!token && <p className="member-smb-status is-error" role="alert">Bitte melde dich erneut an.</p>}
    <div className="member-smb-actions">
      <button type="submit" disabled={Boolean(pending) || !token || saved}>{pending === "test" ? "Verbindung wird geprüft …" : "Verbindung testen"}</button>
      <button type="button" className="is-primary" disabled={Boolean(pending) || !tested || !token || saved} onClick={() => void run("save")}>{pending === "save" ? "Wird gespeichert …" : "Verbindung speichern"}</button>
      {onCancel && <button type="button" disabled={Boolean(pending)} onClick={onCancel}>Abbrechen</button>}
    </div>
    <p className="member-smb-hint">Der Test speichert keine Verbindung. Beim Speichern wird die Freigabe erneut geprüft.</p>
  </form>;
}
