import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CLOUD_PROVIDER_LABELS, createCloudConnectionsApi, cloudConnectionError } from "../../api/cloudConnectionsApi.js";
import "./MemberCloudConnectionForm.css";

function ProviderConfiguration({ api, profile, onSaved }) {
  const [clientId, setClientId] = useState(profile.clientId || ""), [secret, setSecret] = useState("");
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const mounted = useRef(false), controller = useRef(null), secretInput = useRef(null), busy = useRef(false);
  useEffect(() => {
    mounted.current = true; const input = secretInput.current;
    return () => { mounted.current = false; controller.current?.abort(); if (input) input.value = ""; };
  }, []);
  if (!profile.canManageConfiguration) return null;
  return <form className="member-cloud-admin" autoComplete="off" aria-label="Cloud-Anbieter konfigurieren" onSubmit={async event => {
    event.preventDefault(); if (busy.current || !profile.writable) return;
    busy.current = true; setPending(true); setError(""); controller.current = new AbortController();
    try {
      const next = await api.configureProvider(profile.provider, { clientId, ...(secret ? { clientSecret: secret } : {}) }, { revision: profile.revision, signal: controller.current.signal });
      if (!mounted.current || controller.current.signal.aborted) return;
      setSecret(""); if (secretInput.current) secretInput.current.value = ""; onSaved(next);
    } catch (failure) { if (mounted.current && !controller.current.signal.aborted) setError(cloudConnectionError(failure)); }
    finally { if (mounted.current) { setPending(false); busy.current = false; } }
  }}>
    <strong>Anbieter-Konfiguration für Systemadministratoren</strong>
    <p>Hinterlege die Daten deiner vorhandenen Anbieter-App. Die Weiterleitungsadresse muss in dieser App eingetragen sein.</p>
    <label>Weiterleitungsadresse<input value={profile.redirectUri || ""} readOnly placeholder="Öffentliche Bonni-Adresse noch nicht eingerichtet" /></label>
    {!profile.writable && <p role="status">Die Konfiguration wird durch die Serverumgebung festgelegt und ist hier schreibgeschützt.</p>}
    <label>Client-ID<input name="cloud-client-id" required maxLength={1024} value={clientId} onChange={event => setClientId(event.target.value)} disabled={pending || !profile.writable} autoCapitalize="none" spellCheck={false} /></label>
    {profile.writable && <label>Client-Secret<input ref={secretInput} name="cloud-client-secret" type="password" maxLength={4096} value={secret}
      required={!profile.hasClientSecret || clientId !== profile.clientId} onChange={event => setSecret(event.target.value)} disabled={pending}
      autoComplete="new-password" placeholder={profile.hasClientSecret ? "Leer lassen, um das gespeicherte Secret zu behalten" : "Client-Secret der vorhandenen App"} /></label>}
    {error && <p className="member-cloud-status is-error" role="alert">{error}</p>}
    {profile.writable && <button type="submit" disabled={pending}>{pending ? "Konfiguration wird gespeichert …" : "Anbieter-Konfiguration speichern"}</button>}
  </form>;
}

export default function MemberCloudConnectionForm({ token, provider, onConnected, onChanged }) {
  const title = CLOUD_PROVIDER_LABELS[provider] || "Cloud";
  const api = useMemo(() => createCloudConnectionsApi(token), [token]);
  const [snapshot, setSnapshot] = useState({ token: null, provider: null, profile: null });
  const [name, setName] = useState(title), [readOnly, setReadOnly] = useState(false);
  const [pending, setPending] = useState(""), [loading, setLoading] = useState(true), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [showConfiguration, setShowConfiguration] = useState(false);
  const mounted = useRef(false), identity = useRef({ token, provider }), active = useRef(null), loadingController = useRef(null), generation = useRef(0);
  const callbacks = useRef({ onConnected, onChanged }); callbacks.current = { onConnected, onChanged }; identity.current = { token, provider };
  const form = useRef(null);
  const profile = snapshot.token === token && snapshot.provider === provider ? snapshot.profile : null;

  function sameOwner(owner) { return mounted.current && identity.current.token === owner.token && identity.current.provider === owner.provider; }
  function release(operation, { cancel = true, close = true } = {}) {
    clearInterval(operation.poll); clearTimeout(operation.timeout); clearTimeout(operation.closedTimer);
    if (operation.channel) { operation.channel.onmessage = null; try { operation.channel.close(); } catch { /* Already closed. */ } operation.channel = null; }
    operation.controller.abort();
    if (close) { try { operation.popup?.close(); } catch { /* The external window may already be gone. */ } }
    if (cancel && operation.grantId) void operation.api.cancel(operation.grantId).catch(() => {});
    if (active.current === operation) active.current = null;
  }
  const load = useCallback(async () => {
    const request = ++generation.current; loadingController.current?.abort(); const controller = new AbortController(); loadingController.current = controller;
    setLoading(true);
    try {
      const next = await api.providerConfig(provider, { signal: controller.signal });
      if (mounted.current && !controller.signal.aborted && generation.current === request && identity.current.token === token && identity.current.provider === provider) {
        setSnapshot({ token, provider, profile: next }); setError("");
      }
    } catch (failure) { if (mounted.current && !controller.signal.aborted && generation.current === request) { setSnapshot({ token, provider, profile: null }); setError(cloudConnectionError(failure)); } }
    finally { if (mounted.current && generation.current === request) setLoading(false); }
  }, [api, token, provider]);

  useEffect(() => {
    mounted.current = true; setName(CLOUD_PROVIDER_LABELS[provider] || "Cloud"); setReadOnly(false); setPending(""); setError(""); setNotice(""); setShowConfiguration(false); setSnapshot({ token, provider, profile: null }); void load();
    return () => { mounted.current = false; generation.current++; loadingController.current?.abort(); if (active.current) release(active.current); };
  }, [load, token, provider]);

  async function acceptCallback(operation, data) {
    if (!operation || operation.phase !== "waiting" || active.current !== operation || !sameOwner(operation)
      || !data || typeof data !== "object" || Array.isArray(data) || data.type !== "bonni.cloud-oauth" || data.provider !== operation.provider || data.state !== operation.state
      || Object.keys(data).some(key => !["type", "provider", "state", "code", "error"].includes(key))) return;
    if (data.error !== undefined || typeof data.code !== "string" || !data.code.length || data.code.length > 8192 || /[\u0000-\u001f\u007f]/u.test(data.code)) {
      release(operation); setPending(""); setError("Die Anmeldung wurde abgebrochen oder nicht freigegeben."); return;
    }
    operation.phase = "completing"; clearInterval(operation.poll); clearTimeout(operation.closedTimer);
    if (operation.channel) { operation.channel.onmessage = null; try { operation.channel.close(); } catch { /* Already closed. */ } operation.channel = null; }
    try { operation.popup.close(); } catch { /* No additional navigation. */ }
    setPending("complete");
    try {
      const connection = await operation.api.complete({ grantId: operation.grantId, provider: operation.provider, state: operation.state, code: data.code }, { signal: operation.controller.signal });
      if (!sameOwner(operation) || operation.controller.signal.aborted || active.current !== operation) return;
      release(operation, { cancel: false }); setPending(""); setNotice("Die Cloud-Verbindung wurde gespeichert.");
      try { await (callbacks.current.onConnected || callbacks.current.onChanged)?.(connection); }
      catch { if (sameOwner(operation)) setError("Die Verbindung wurde gespeichert, aber die Ansicht konnte nicht aktualisiert werden."); }
    } catch (failure) { if (sameOwner(operation) && active.current === operation) { release(operation); setPending(""); setError(cloudConnectionError(failure)); } }
  }
  useEffect(() => {
    function receive(event) {
      const operation = active.current;
      if (!operation || event.origin !== window.location.origin || event.source !== operation.popup) return;
      void acceptCallback(operation, event.data);
    }
    window.addEventListener("message", receive); return () => window.removeEventListener("message", receive);
  }, [api, token, provider]);

  function cancel() {
    const operation = active.current; if (!operation) return;
    release(operation); setPending(""); setError(""); setNotice("Die Anmeldung wurde abgebrochen.");
  }
  async function connect() {
    if (active.current || !profile?.configured || !form.current?.reportValidity() || !token) return;
    let popup; try { popup = window.open("about:blank", "", "popup,width=620,height=760"); } catch { /* Blocked by this browser. */ }
    if (!popup) { setError("Bitte erlaube das Anmeldefenster und versuche es erneut."); return; }
    try { popup.document.title = "Cloud-Anmeldung"; popup.document.body.textContent = "Die sichere Anmeldung wird vorbereitet …"; } catch { /* The empty popup may not expose a document in every browser. */ }
    const operation = { token, provider, popup, api, controller: new AbortController(), phase: "starting", grantId: null };
    active.current = operation; setPending("start"); setError(""); setNotice("");
    try {
      const grant = await api.start({ name, provider, folder: "", readOnly }, { signal: operation.controller.signal });
      if (!sameOwner(operation) || operation.controller.signal.aborted || active.current !== operation) { void api.cancel(grant.grantId).catch(() => {}); return; }
      operation.grantId = grant.grantId; operation.state = grant.state;
      const authorization = new URL(grant.authorizationUrl);
      if (authorization.searchParams.get("redirect_uri") !== profile.redirectUri || authorization.searchParams.get("client_id") !== profile.clientId || popup.closed) throw Object.assign(new Error(), { code: "CLOUD_RESPONSE_INVALID" });
      if (typeof window.BroadcastChannel === "function") {
        try {
          operation.channel = new window.BroadcastChannel(`bonni.cloud-oauth:${grant.state}`);
          operation.channel.onmessage = event => {
            if (event.origin !== window.location.origin) return;
            void acceptCallback(operation, event.data);
          };
        } catch { operation.channel = null; /* The checked opener callback remains available. */ }
      }
      operation.phase = "waiting"; popup.location.replace(grant.authorizationUrl);
      operation.timeout = setTimeout(() => { if (active.current === operation && sameOwner(operation)) { release(operation); setPending(""); setError("Die Anmeldung ist abgelaufen. Starte sie erneut."); } }, 10 * 60 * 1000);
      operation.poll = setInterval(() => {
        if (active.current !== operation || operation.phase !== "waiting") return;
        let closed = false; try { closed = popup.closed; } catch { closed = true; }
        if (closed && !operation.channel && !operation.closedTimer) operation.closedTimer = setTimeout(() => { if (active.current === operation && operation.phase === "waiting" && sameOwner(operation)) cancel(); }, 200);
      }, 500);
      setPending("waiting");
    } catch (failure) { if (sameOwner(operation) && active.current === operation) { release(operation); setPending(""); setError(cloudConnectionError(failure)); } }
  }

  return <div className="member-cloud-form" aria-label={`${title} verbinden`}>
    <p>Melde dich im offiziellen Fenster von {title} an. Bonni erhält hier kein Passwort deines Cloud-Kontos.</p>
    {loading && <p role="status">Anbieter-Konfiguration wird geprüft …</p>}
    {error && <p className="member-cloud-status is-error" role="alert">{error}</p>}{notice && <p className="member-cloud-status" role="status">{notice}</p>}
    {profile && !profile.configured && <p className="member-cloud-status" role="status">{title} ist in Bonni noch nicht eingerichtet. Die Daten der vorhandenen Anbieter-App müssen zuerst hinterlegt werden.{!profile.canManageConfiguration && " Bitte wende dich an einen Systemadministrator."}</p>}
    {!loading && !profile && <button type="button" onClick={() => void load()}>Konfiguration erneut prüfen</button>}
    {profile && <>
      <form ref={form} className="member-cloud-preferences" onSubmit={event => { event.preventDefault(); void connect(); }}>
        <label>Name<input name="cloud-connection-name" required maxLength={100} value={name} disabled={Boolean(pending)} onChange={event => setName(event.target.value)} /></label>
        <label className="member-cloud-readonly"><input type="checkbox" checked={readOnly} disabled={Boolean(pending)} onChange={event => setReadOnly(event.target.checked)} />Nur lesend verwenden</label>
        <button type="submit" className="is-primary" disabled={!profile.configured || Boolean(pending)}>{pending ? pending === "complete" ? "Verbindung wird gespeichert …" : "Anmeldung läuft …" : `Mit ${title} anmelden`}</button>
        {pending && <button type="button" onClick={cancel}>Anmeldung abbrechen</button>}
        {pending === "waiting" && <p role="status">Schließe die Anmeldung beim Anbieter ab. Falls das Fenster geschlossen wurde, kannst du die Anmeldung hier abbrechen und neu starten.</p>}
      </form>
      {profile.canManageConfiguration && <>
        <button type="button" disabled={Boolean(pending)} onClick={() => setShowConfiguration(value => !value)} aria-expanded={showConfiguration || !profile.configured}>Anbieter-Konfiguration</button>
        <button type="button" disabled={Boolean(pending) || loading} onClick={() => void load()}>Konfiguration neu laden</button>
        {(showConfiguration || !profile.configured) && <ProviderConfiguration key={`${token}:${provider}:${profile.revision}`} api={api} profile={profile} onSaved={next => { setSnapshot({ token, provider, profile: next }); setNotice("Die Anbieter-Konfiguration wurde gespeichert."); }} />}
      </>}
    </>}
  </div>;
}
