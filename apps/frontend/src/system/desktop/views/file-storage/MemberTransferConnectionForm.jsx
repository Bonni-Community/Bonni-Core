import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createTransferConnectionsApi, defaultTransferPort, transferConnectionError, transferObservedFingerprint } from "../../api/transferConnectionsApi.js";
import "./MemberTransferConnectionForm.css";

const emptyConfig = () => ({ name: "", server: "", protocol: "ftps", mode: "auto", port: null, ftpsMode: "explicit",
  folder: "/", readOnly: false, allowInsecure: false, hostFingerprint: "", username: "", password: "" });
const targetKey = config => JSON.stringify([config.server.trim().toLowerCase(), config.protocol,
  config.port == null ? defaultTransferPort(config) : Number(config.port)]);

export default function MemberTransferConnectionForm({ token, onConnected, onChanged }) {
  const [snapshot, setSnapshot] = useState(() => ({ token, config: emptyConfig() }));
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [tested, setTested] = useState(false);
  const [saved, setSaved] = useState(false);
  const [challenge, setChallenge] = useState(null);
  const [compared, setCompared] = useState(false);
  const api = useMemo(() => createTransferConnectionsApi(token), [token]);
  const mounted = useRef(false), identity = useRef(token), operation = useRef(null), version = useRef(0);
  const callbacks = useRef({ onConnected, onChanged });
  identity.current = token; callbacks.current = { onConnected, onChanged };
  const form = useRef(null), password = useRef(null), port = useRef(null), manualId = useId();
  const config = snapshot.token === token ? snapshot.config : emptyConfig();
  const manual = config.mode === "manual";
  const currentChallenge = challenge?.token === token && challenge.target === targetKey(config) ? challenge : null;

  useEffect(() => {
    const secret = password.current;
    mounted.current = true; version.current++; operation.current?.controller.abort(); operation.current = null;
    if (secret) secret.value = "";
    setSnapshot({ token, config: emptyConfig() }); setPending(""); setError(""); setNotice(""); setTested(false); setSaved(false); setChallenge(null); setCompared(false);
    return () => { mounted.current = false; version.current++; operation.current?.controller.abort(); operation.current = null; if (secret) secret.value = ""; };
  }, [token]);

  function change(key, value) {
    if (operation.current) return;
    const next = { ...config, [key]: value };
    if (targetKey(config) !== targetKey(next) || key === "protocol") {
      next.hostFingerprint = ""; next.allowInsecure = false; setChallenge(null); setCompared(false);
    } else if (key === "hostFingerprint") { setChallenge(null); setCompared(false); }
    version.current++; setTested(false); setSaved(false); setError(""); setNotice(""); setSnapshot({ token, config: next });
  }
  function selectManual() { change("mode", "manual"); window.requestAnimationFrame(() => port.current?.focus()); }
  function confirmFingerprint() {
    if (operation.current || !compared || !currentChallenge || config.protocol !== "sftp") return;
    change("hostFingerprint", currentChallenge.fingerprint);
    setNotice("Der bestätigte Fingerabdruck wurde übernommen. Teste die Verbindung jetzt erneut.");
  }
  async function run(kind) {
    if (operation.current || !token || kind === "save" && !tested || !form.current?.reportValidity()) return;
    const controller = new AbortController(), current = { controller, token, version: version.current };
    operation.current = current; setPending(kind); setError(""); setNotice("");
    const valid = () => mounted.current && !controller.signal.aborted && identity.current === token && operation.current === current && version.current === current.version;
    try {
      if (kind === "test") {
        await api.test(config, { signal: controller.signal });
        if (!valid()) return;
        setChallenge(null); setCompared(false); setTested(true); setNotice("Verbindung erfolgreich geprüft. Du kannst sie jetzt speichern.");
      } else {
        const connection = await api.create(config, { signal: controller.signal });
        if (!valid()) return;
        setSnapshot(value => ({ token, config: { ...value.config, password: "" } })); if (password.current) password.current.value = "";
        setTested(false); setSaved(true); setNotice("Die Verbindung wurde gespeichert.");
        try { await (callbacks.current.onConnected || callbacks.current.onChanged)?.(connection); }
        catch { if (mounted.current && identity.current === token) setError("Die Verbindung wurde gespeichert, aber die Ansicht konnte nicht aktualisiert werden."); }
      }
    } catch (failure) {
      if (!valid()) return;
      setTested(false); setError(transferConnectionError(failure));
      const fingerprint = transferObservedFingerprint(failure);
      if (config.protocol === "sftp" && fingerprint && !config.hostFingerprint) {
        setChallenge({ token, target: targetKey(config), fingerprint }); setCompared(false);
      } else { setChallenge(null); setCompared(false); }
      if (config.mode === "auto") { setSnapshot({ token, config: { ...config, mode: "manual" } }); window.requestAnimationFrame(() => port.current?.focus()); }
    } finally { if (mounted.current && identity.current === token && operation.current === current) { operation.current = null; setPending(""); } }
  }

  return <form ref={form} className="member-transfer-form" aria-label="FTP- oder SFTP-Verbindung einrichten" autoComplete="off" aria-busy={Boolean(pending)}
    onSubmit={event => { event.preventDefault(); void run("test"); }}>
    <p className="member-transfer-intro">Verbinde deinen Dateiserver über FTPS oder SFTP. Das Protokoll und die Zugangsdaten legst du selbst fest.</p>
    <div className="member-transfer-mode"><span>{manual ? "Manuelle Einrichtung" : "Automatische Einrichtung"}</span>
      <button type="button" aria-expanded={manual} aria-controls={manualId} disabled={Boolean(pending)} onClick={selectManual}>Manuell einstellen</button>
      {manual && <button type="button" disabled={Boolean(pending)} onClick={() => change("mode", "auto")}>Automatisch versuchen</button>}
    </div>
    <div className="member-transfer-fields">
      <label>Name<input name="transfer-name" required maxLength={100} value={config.name} disabled={Boolean(pending)} placeholder="Mein Dateiserver" onChange={event => change("name", event.target.value)} /></label>
      <label>Server<input name="transfer-server" required maxLength={253} value={config.server} disabled={Boolean(pending)} autoCapitalize="none" spellCheck={false} placeholder="dateien.beispiel.de" onChange={event => change("server", event.target.value)} /></label>
      <label>Protokoll<select name="transfer-protocol" value={config.protocol} disabled={Boolean(pending)} onChange={event => change("protocol", event.target.value)}><option value="ftps">FTPS (TLS)</option><option value="sftp">SFTP (SSH)</option><option value="ftp">FTP</option></select></label>
      <label>Benutzername<input name="transfer-username" required maxLength={255} value={config.username} disabled={Boolean(pending)} autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={event => change("username", event.target.value)} /></label>
      <label className="member-transfer-wide">Passwort<input ref={password} name="transfer-password" type="password" required maxLength={4096} value={config.password} disabled={Boolean(pending)} autoComplete="new-password" onChange={event => change("password", event.target.value)} /></label>
    </div>
    {config.protocol === "ftp" && <div className="member-transfer-plaintext"><p>FTP überträgt Benutzername, Passwort und Dateien unverschlüsselt.</p><label><input name="transfer-insecure" type="checkbox" required checked={config.allowInsecure} disabled={Boolean(pending)} onChange={event => change("allowInsecure", event.target.checked)} />Ich möchte diese unverschlüsselte FTP-Verbindung ausdrücklich verwenden.</label></div>}
    {manual && <fieldset id={manualId} className="member-transfer-advanced"><legend>Manuelle Einstellungen</legend><div className="member-transfer-fields">
      <label>Port<input ref={port} name="transfer-port" type="number" min="1" max="65535" required value={config.port ?? defaultTransferPort(config)} disabled={Boolean(pending)} onChange={event => change("port", event.target.value)} /></label>
      {config.protocol === "ftps" && <label>FTPS-Verbindungsart<select name="transfer-ftps-mode" value={config.ftpsMode} disabled={Boolean(pending)} onChange={event => change("ftpsMode", event.target.value)}><option value="explicit">Explizites TLS</option><option value="implicit">Implizites TLS</option></select></label>}
      <label className="member-transfer-wide">Startordner<input name="transfer-folder" required maxLength={2048} value={config.folder} disabled={Boolean(pending)} spellCheck={false} placeholder="/" onChange={event => change("folder", event.target.value)} /></label>
      {config.protocol === "sftp" && <label className="member-transfer-wide">Vertrauenswürdiger SHA256-Fingerabdruck<input name="transfer-fingerprint" maxLength={50} value={config.hostFingerprint} disabled={Boolean(pending)} autoCapitalize="none" spellCheck={false} placeholder="SHA256:…" onChange={event => change("hostFingerprint", event.target.value)} /></label>}
    </div><label className="member-transfer-readonly"><input type="checkbox" checked={config.readOnly} disabled={Boolean(pending)} onChange={event => change("readOnly", event.target.checked)} />Nur lesend verwenden</label></fieldset>}
    {currentChallenge && <section className="member-transfer-host-key" aria-label="SFTP-Fingerabdruck prüfen"><strong>SFTP-Host-Schlüssel bestätigen</strong><p>Vergleiche diesen Fingerabdruck mit einer vertrauenswürdigen Angabe des Serverbetreibers, bevor du ihn übernimmst.</p><code>{currentChallenge.fingerprint}</code><label><input type="checkbox" checked={compared} disabled={Boolean(pending)} onChange={event => setCompared(event.target.checked)} />Ich habe den Fingerabdruck über eine unabhängige Quelle geprüft.</label><button type="button" disabled={!compared || Boolean(pending)} onClick={confirmFingerprint}>Fingerabdruck bestätigen</button></section>}
    {error && <p className="member-transfer-status is-error" role="alert">{error}</p>}{notice && <p className="member-transfer-status" role="status">{notice}</p>}
    {!token && <p className="member-transfer-status is-error" role="alert">Bitte melde dich erneut an.</p>}
    <div className="member-transfer-actions"><button type="submit" disabled={Boolean(pending) || !token || saved}>{pending === "test" ? "Verbindung wird geprüft …" : "Verbindung testen"}</button><button type="button" className="is-primary" disabled={Boolean(pending) || !tested || !token || saved} onClick={() => void run("save")}>{pending === "save" ? "Wird gespeichert …" : "Verbindung speichern"}</button></div>
    <p className="member-transfer-hint">Der Test speichert keine Verbindung. Beim Speichern wird sie erneut geprüft. Es erfolgt kein automatischer Wechsel zu unverschlüsseltem FTP.</p>
  </form>;
}
