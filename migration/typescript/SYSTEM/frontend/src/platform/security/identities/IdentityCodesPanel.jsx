import { useEffect, useRef, useState } from "react";
import { listIdentityCodes, issueIdentityCode, displayIdentityCode, revokeIdentityCode, identityErrorMessage } from "./identitiesApi.js";
import "./identities.css";

function localExpiryIso(value) {
  if (!value) return null;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?$/.exec(value);
  const parsed = new Date(value);
  const invalid = code => { throw Object.assign(new Error(code), { code }); };
  if (!parts || !Number.isFinite(parsed.getTime()) || parsed.getFullYear() !== Number(parts[1]) || parsed.getMonth() + 1 !== Number(parts[2]) || parsed.getDate() !== Number(parts[3])) invalid("IDENTITY_EXPIRY_INVALID");
  if (parsed.getHours() !== Number(parts[4]) || parsed.getMinutes() !== Number(parts[5]) || parts[6] && parsed.getSeconds() !== Number(parts[6])) invalid("IDENTITY_LOCAL_TIME_INVALID");
  return parsed.toISOString();
}

export default function IdentityCodesPanel({ token, identityId, displayName = "Identität", onBusyChange, api = { listIdentityCodes, issueIdentityCode, displayIdentityCode, revokeIdentityCode } }) {
  const [codes, setCodes] = useState([]), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [label, setLabel] = useState("QR-Code"), [expires, setExpires] = useState("");
  const [issued, setIssued] = useState(null), [error, setError] = useState(""), [revoking, setRevoking] = useState(null);
  const locked = useRef(false), generation = useRef(0);
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => () => { onBusyChange?.(false); }, [onBusyChange]);
  useEffect(() => {
    const controller = new AbortController(), attempt = ++generation.current;
    setCodes([]); setIssued(null); setRevoking(null); setError(""); setLoading(true); locked.current = false; setBusy(false);
    if (!identityId) { setLoading(false); return; }
    api.listIdentityCodes(token, identityId, controller.signal).then(result => { if (!controller.signal.aborted && generation.current === attempt) setCodes(result); }).catch(err => { if (!controller.signal.aborted) setError(identityErrorMessage(err)); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { generation.current++; controller.abort(); };
  }, [token, identityId]);
  async function issue(event) {
    event.preventDefault(); if (locked.current || !identityId) return;
    locked.current = true; setBusy(true); setError(""); const attempt = generation.current;
    try {
      const result = await api.issueIdentityCode(token, identityId, { label: label.trim(), expiresAt: localExpiryIso(expires) });
      if (generation.current !== attempt) return;
      setCodes(rows => [result.credential, ...rows]); setIssued(result);
    } catch (err) { if (generation.current === attempt) setError(identityErrorMessage(err)); }
    finally { if (generation.current === attempt) { locked.current = false; setBusy(false); } }
  }
  async function revoke() {
    if (locked.current || !revoking) return; locked.current = true; setBusy(true); setError("");
    const target = revoking, attempt = generation.current;
    try {
      await api.revokeIdentityCode(token, identityId, target);
      if (generation.current !== attempt) return;
      setCodes(rows => rows.map(row => row.id === target ? { ...row, revokedAt: new Date().toISOString() } : row));
      setIssued(current => current?.credential.id === target ? null : current); setRevoking(null);
    } catch (err) { if (generation.current === attempt) setError(identityErrorMessage(err)); }
    finally { if (generation.current === attempt) { locked.current = false; setBusy(false); } }
  }
  async function display(codeId) {
    if (locked.current) return; locked.current = true; setBusy(true); setError("");
    const attempt = generation.current;
    try { const result = await api.displayIdentityCode(token, identityId, codeId); if (generation.current === attempt) setIssued(result); }
    catch (err) { if (generation.current === attempt) setError(identityErrorMessage(err)); }
    finally { if (generation.current === attempt) { locked.current = false; setBusy(false); } }
  }
  if (!identityId) return <p>Für diesen technischen Zugang ist keine persönliche Identität zugeordnet.</p>;
  return <section className="identity-codes" aria-label="QR-Codes der Identität">
    <h3>{displayName}</h3><p>Ein QR-Code erkennt diese Identität in allen angebundenen Apps wieder. Mitgliedschaft, Mitarbeit und die Freigabe einzelner Leistungen werden separat verwaltet.</p>
    {error ? <p role="alert">{error}</p> : null}
    <form onSubmit={issue}>
      <label>Bezeichnung<input aria-label="QR-Bezeichnung" value={label} onChange={event => setLabel(event.target.value)} maxLength={80} required disabled={busy} /></label>
      <label>Gültig bis (optional)<input aria-label="QR gültig bis" type="datetime-local" value={expires} onChange={event => setExpires(event.target.value)} disabled={busy} /></label>
      <button type="submit" disabled={loading || busy || !label.trim() || Boolean(issued)}>QR-Code erstellen</button>
    </form>
    {issued ? <div className="identity-issued" role="status">
      <h4>QR-Code für {displayName}</h4><img src={issued.qrCodeDataUrl} alt={`QR-Code für ${displayName}`} width={256} height={256} />
      <p>Dieser QR-Code bleibt bis zur Sperrung oder seinem Ablauf gültig und kann erneut angezeigt werden.</p>
      <a href={issued.qrCodeDataUrl} download="Bonni-Identitaet-QR.png">QR-Code herunterladen</a>
      <button type="button" onClick={() => setIssued(null)}>Anzeige schließen</button>
    </div> : null}
    {loading ? <p role="status">QR-Codes werden geladen …</p> : <ul>{codes.map(row => <li key={row.id}><div><strong>{row.label}</strong><small>{row.revokedAt ? "Gesperrt" : row.expiresAt && new Date(row.expiresAt) <= new Date() ? "Abgelaufen" : "Aktiv"}{row.expiresAt ? ` · bis ${new Date(row.expiresAt).toLocaleString("de-DE")}` : " · ohne Ablaufdatum"}</small></div>{!row.revokedAt ? <div><button type="button" disabled={busy || Boolean(row.expiresAt && new Date(row.expiresAt) <= new Date())} onClick={() => display(row.id)}>QR anzeigen</button><button type="button" disabled={busy} onClick={() => setRevoking(row.id)}>Sperren</button></div> : null}</li>)}</ul>}
    {revoking ? <div role="alertdialog" aria-label="QR-Code sperren"><p>Diesen QR-Code sperren? Die Identität und ihre bisherigen Vorgänge bleiben erhalten.</p><button type="button" disabled={busy} onClick={revoke}>QR-Code sperren</button><button type="button" disabled={busy} onClick={() => setRevoking(null)}>Abbrechen</button></div> : null}
  </section>;
}
