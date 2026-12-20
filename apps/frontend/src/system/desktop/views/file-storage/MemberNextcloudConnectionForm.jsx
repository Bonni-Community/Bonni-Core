import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createNextcloudConnectionsApi, nextcloudAutomaticDavUrl, nextcloudConnectionError } from "../../api/nextcloudConnectionsApi.js";
import "./MemberNextcloudConnectionForm.css";

const emptyConfig = () => ({ name: "", server: "", username: "", password: "", mode: "auto", webdavUrl: "", folder: "", readOnly: false });

/** Credentials stay in this mounted form and travel only through Core's API. */
export default function MemberNextcloudConnectionForm({ token, onConnected, onChanged, onCancel }) {
  const [snapshot, setSnapshot] = useState(() => ({ token, config: emptyConfig() }));
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [tested, setTested] = useState(false);
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState("");
  const api = useMemo(() => createNextcloudConnectionsApi(token), [token]);
  const mounted = useRef(false), identity = useRef(token), operation = useRef(null), version = useRef(0);
  const callbacks = useRef({ onConnected, onChanged });
  callbacks.current = { onConnected, onChanged }; identity.current = token;
  const inputs = useRef(null), password = useRef(null), manualDav = useRef(null);
  const manualId = useId();
  const generatedDav = useRef(null);
  const config = snapshot.token === token ? snapshot.config : emptyConfig();
  const manual = config.mode === "manual";

  useEffect(() => {
    const secretField = password.current;
    mounted.current = true; version.current++; operation.current?.controller.abort(); operation.current = null; generatedDav.current = null;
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
    const next = { ...config, [key]: value };
    if (key === "webdavUrl") generatedDav.current = null;
    else if (["server", "username"].includes(key) && generatedDav.current !== null && config.webdavUrl === generatedDav.current) {
      next.webdavUrl = nextcloudAutomaticDavUrl(next.server, next.username); generatedDav.current = next.webdavUrl;
    }
    if (key === "mode" && value === "manual" && !next.webdavUrl) {
      next.webdavUrl = nextcloudAutomaticDavUrl(next.server, next.username); generatedDav.current = next.webdavUrl;
    }
    setSnapshot({ token, config: next });
  }
  function selectManual() { change("mode", "manual"); window.requestAnimationFrame(() => manualDav.current?.focus()); }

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
      setTested(false); setError(nextcloudConnectionError(failure));
      if (config.mode === "auto") {
        const next = { ...config, mode: "manual" };
        if (!next.webdavUrl) { next.webdavUrl = nextcloudAutomaticDavUrl(next.server, next.username); generatedDav.current = next.webdavUrl; }
        setSnapshot({ token, config: next });
        window.requestAnimationFrame(() => manualDav.current?.focus());
      }
    } finally {
      if (mounted.current && identity.current === token && operation.current === current) {
        setPending(""); operation.current = null;
      }
    }
  }

  return <form ref={inputs} className="member-nextcloud-form" autoComplete="off" aria-label="Nextcloud-Verbindung einrichten"
    aria-busy={Boolean(pending)} onSubmit={event => { event.preventDefault(); void run("test"); }}>
    <p className="member-nextcloud-intro">Verbinde dein Nextcloud-Konto über HTTPS. Verwende dafür ein App-Passwort aus deinen Nextcloud-Einstellungen.</p>
    <div className="member-nextcloud-mode">
      <span>{manual ? "Manuelle Einrichtung" : "Automatische Einrichtung"}</span>
      <button type="button" aria-expanded={manual} aria-controls={manualId} disabled={Boolean(pending)} onClick={selectManual}>Manuell einstellen</button>
      {manual && <button type="button" disabled={Boolean(pending)} onClick={() => change("mode", "auto")}>Automatisch versuchen</button>}
    </div>
    {!manual && <p className="member-nextcloud-hint">{config.webdavUrl ? "Bonni prüft die eingegebene WebDAV-Adresse. Deine Einstellungen bleiben erhalten." : "Bonni ermittelt die WebDAV-Adresse deiner Nextcloud-Installation. Bereits eingegebene Einstellungen bleiben erhalten."}</p>}
    <div className="member-nextcloud-fields">
      <label>Name<input name="nextcloud-name" required maxLength={100} value={config.name} disabled={Boolean(pending)}
        placeholder="Meine Nextcloud" onChange={event => change("name", event.target.value)} /></label>
      <label>Server-Adresse<input name="nextcloud-server" type="url" required maxLength={2048} value={config.server} disabled={Boolean(pending)} autoCapitalize="none" spellCheck={false}
        placeholder="https://cloud.beispiel.de/nextcloud" onChange={event => change("server", event.target.value)} /></label>
      <label>Benutzername<input name="nextcloud-username" required maxLength={255} value={config.username} disabled={Boolean(pending)} autoCapitalize="none" spellCheck={false}
        autoComplete="off" onChange={event => change("username", event.target.value)} /></label>
      <label>App-Passwort<input ref={password} name="nextcloud-password" type="password" required maxLength={4096} value={config.password} disabled={Boolean(pending)}
        autoComplete="new-password" onChange={event => change("password", event.target.value)} /></label>
    </div>
    {manual && <fieldset id={manualId} className="member-nextcloud-advanced">
      <legend>Manuelle Einstellungen</legend>
      <div className="member-nextcloud-fields">
        <label className="member-nextcloud-wide">WebDAV-Adresse<input ref={manualDav} name="nextcloud-webdav" type="url" required maxLength={2048} value={config.webdavUrl} disabled={Boolean(pending)} autoCapitalize="none" spellCheck={false}
          placeholder="https://cloud.beispiel.de/nextcloud/remote.php/dav/files/benutzer/" onChange={event => change("webdavUrl", event.target.value)} /></label>
        <label className="member-nextcloud-wide">Unterordner (optional)<input name="nextcloud-folder" maxLength={2048} value={config.folder} disabled={Boolean(pending)} spellCheck={false} placeholder="Belege/2026"
          onChange={event => change("folder", event.target.value)} /></label>
      </div>
      <p className="member-nextcloud-hint">Die WebDAV-Adresse findest du in deinen Nextcloud-Dateieinstellungen. Sie muss zum selben HTTPS-Server gehören.</p>
      <label className="member-nextcloud-readonly"><input type="checkbox" checked={config.readOnly} disabled={Boolean(pending)} onChange={event => change("readOnly", event.target.checked)} />Nur lesend verwenden</label>
    </fieldset>}
    {error && <p className="member-nextcloud-status is-error" role="alert">{error}</p>}
    {notice && <p className="member-nextcloud-status" role="status">{notice}</p>}
    {!token && <p className="member-nextcloud-status is-error" role="alert">Bitte melde dich erneut an.</p>}
    <div className="member-nextcloud-actions">
      <button type="submit" disabled={Boolean(pending) || !token || saved}>{pending === "test" ? "Verbindung wird geprüft …" : "Verbindung testen"}</button>
      <button type="button" className="is-primary" disabled={Boolean(pending) || !tested || !token || saved} onClick={() => void run("save")}>{pending === "save" ? "Wird gespeichert …" : "Verbindung speichern"}</button>
      {onCancel && <button type="button" disabled={Boolean(pending)} onClick={onCancel}>Abbrechen</button>}
    </div>
    <p className="member-nextcloud-hint">Der Test speichert keine Verbindung. Beim Speichern wird die Verbindung erneut geprüft.</p>
  </form>;
}
