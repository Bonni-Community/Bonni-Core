import { useEffect, useRef, useState } from "react";
import IdentityCodesPanel from "./IdentityCodesPanel.jsx";
import IdentityCodeInput from "./IdentityCodeInput.jsx";
import { listIdentities, createIdentity, identifyPersonCode, identityErrorMessage } from "./identitiesApi.js";
import "./identities.css";

export default function IdentityRegistry({ token, onClose, api = { listIdentities, createIdentity, identifyPersonCode } }) {
  const creationKey = useRef(null), appliedQuery = useRef("");
  const dialog = useRef(null), generation = useRef(0), lifecycle = useRef(0), locked = useRef(false), listRequest = useRef(null);
  const [rows, setRows] = useState([]), [cursor, setCursor] = useState(null), [query, setQuery] = useState("");
  const [codesBusy, setCodesBusy] = useState(false);
  const [selected, setSelected] = useState(null), [name, setName] = useState("");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [loading, setLoading] = useState(false);

  async function load(after = "", filter = after ? appliedQuery.current : query, session = lifecycle.current) {
    if (session !== lifecycle.current) return;
    listRequest.current?.abort();
    const controller = new AbortController(); listRequest.current = controller;
    const attempt = ++generation.current; setError(""); setLoading(true);
    try {
      const result = await api.listIdentities(token, filter, after, controller.signal);
      if (session !== lifecycle.current || attempt !== generation.current || controller.signal.aborted) return;
      if (!after) appliedQuery.current = filter;
      setRows(current => after ? [...current, ...result.identities] : result.identities); setCursor(result.nextCursor);
    } catch (err) {
      if (session === lifecycle.current && attempt === generation.current && !controller.signal.aborted) setError(identityErrorMessage(err));
    } finally {
      if (session === lifecycle.current && attempt === generation.current && !controller.signal.aborted) setLoading(false);
    }
  }
  useEffect(() => {
    const session = ++lifecycle.current;
    locked.current = false; creationKey.current = null; appliedQuery.current = "";
    setBusy(false); setCodesBusy(false); setSelected(null); setRows([]); setCursor(null); setQuery(""); setName(""); setError("");
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    load("", "", session);
    return () => { generation.current++; lifecycle.current++; listRequest.current?.abort(); };
  }, [token]);

  async function mutate(work) {
    if (locked.current || codesBusy) return;
    locked.current = true; setBusy(true); setError(""); const session = lifecycle.current;
    try {
      const result = await work(session);
      if (session === lifecycle.current) setSelected(result);
    } catch (err) {
      if (session === lifecycle.current) setError(identityErrorMessage(err));
    } finally {
      if (session === lifecycle.current) { locked.current = false; setBusy(false); }
    }
  }
  async function create(session) {
    creationKey.current ||= crypto.randomUUID();
    const result = await api.createIdentity(token, name.trim(), creationKey.current);
    if (session !== lifecycle.current) return null;
    creationKey.current = null; setName(""); setQuery("");
    await load("", "", session);
    return result;
  }

  return <dialog ref={dialog} className="identity-registry" aria-label="Identitäten" onCancel={event => { if (busy || codesBusy) event.preventDefault(); else onClose(); }}>
    <header><div><h2>Identitäten</h2><p>Eine Person, eine gemeinsame Kennung – für Gäste, Mitglieder und Mitarbeiter.</p></div><button type="button" disabled={busy || codesBusy} onClick={onClose}>Schließen</button></header>
    {error ? <p role="alert">{error}</p> : null}
    <div className="identity-registry-grid"><section>
      <form onSubmit={event => { event.preventDefault(); load(); }}><label>Vorhandene Identität suchen<input aria-label="Identität suchen" value={query} onChange={event => setQuery(event.target.value)} maxLength={160} /></label><button type="submit" disabled={loading || busy}>Suchen</button></form>
      <ul className="identity-person-list">{rows.map(row => <li key={row.identityId}><button type="button" aria-pressed={selected?.identityId === row.identityId} disabled={busy || codesBusy} onClick={() => { setSelected(row); setError(""); }}>{row.displayName}</button></li>)}</ul>
      {loading ? <p role="status">Identitäten werden geladen …</p> : !rows.length ? <p>Keine passende Identität gefunden.</p> : null}
      {cursor ? <button type="button" disabled={loading || busy} onClick={() => load(cursor)}>Weitere laden</button> : null}
      <details><summary>Neue Identität anlegen</summary><form onSubmit={event => { event.preventDefault(); mutate(create); }}><label>Name oder Kennung<input aria-label="Neue Identität" value={name} onChange={event => { creationKey.current = null; setName(event.target.value); }} required maxLength={160} disabled={busy} /></label><button type="submit" disabled={busy || !name.trim()}>Identität anlegen</button></form><p>Die neue Identität kann anschließend in den Apps verwendet werden.</p></details>
      <details><summary>Identität per Code erkennen</summary><IdentityCodeInput disabled={busy || codesBusy} onIdentify={code => mutate(() => api.identifyPersonCode(token, code))} /></details>
    </section><section>{selected ? <IdentityCodesPanel key={selected.identityId} token={token} identityId={selected.identityId} displayName={selected.displayName} onBusyChange={setCodesBusy} {...(api.codes ? { api: api.codes } : {})} /> : <p>Vorhandene Identität auswählen oder eine neue anlegen.</p>}</section></div>
  </dialog>;
}
