import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./MemberConnectionsDialog.css";
import "./MemberNetworkDriveDialog.css";

const STATUS_LABELS = { pending: "Ausstehend", accepted: "Angenommen", declined: "Abgelehnt" };

function NetworkDriveIcon() {
  return <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="6" y="7" width="36" height="23" rx="3" />
    <path d="M6 24h36M20 30v5m8-5v5M14 35h20M24 35v6M9 41h30" />
    <circle cx="11" cy="41" r="2" /><circle cx="37" cy="41" r="2" />
  </svg>;
}

function permissionLabel(permission) {
  return permission === "write" ? "Lesen & Schreiben" : "Lesen";
}

export default function MemberNetworkDriveDialog({ adapter, mode = "create", onClose, onChanged }) {
  const inbox = mode === "invitations";
  const title = inbox ? "Einladungen" : "Netzwerkfestplatte erstellen";
  const [name, setName] = useState("");
  const [email, setEmail] = useState("mitglied@example.org");
  const [permission, setPermission] = useState("read");
  const [invitations, setInvitations] = useState([]);
  const [loading, setLoading] = useState(inbox);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [created, setCreated] = useState(null);
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const nameRef = useRef(null);
  const callbacksRef = useRef({ onClose, onChanged });
  callbacksRef.current = { onClose, onChanged };
  const viewer = adapter?.getViewer?.() || "";

  useEffect(() => {
    const previousFocus = document.activeElement;
    (inbox ? closeRef : nameRef).current?.focus();
    function handleKey(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        callbacksRef.current.onClose?.();
      } else if (event.key === "Tab") {
        const nodes = [...(dialogRef.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]') || [])]
          .filter((element) => element.getClientRects().length);
        const first = nodes[0];
        const last = nodes.at(-1);
        if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
          event.preventDefault(); last?.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current?.contains(document.activeElement))) {
          event.preventDefault(); first?.focus();
        }
      }
    }
    document.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("keydown", handleKey, true);
      if (previousFocus?.isConnected) previousFocus.focus?.();
    };
  }, [inbox]);

  useEffect(() => {
    let active = true;
    setError("");
    setNotice("");
    setCreated(null);
    setInvitations([]);
    if (!inbox) return () => { active = false; };
    setLoading(true);
    Promise.resolve().then(() => adapter.listInvitations()).then((items) => {
      if (active) setInvitations(Array.isArray(items) ? items : []);
    }).catch((failure) => {
      if (active) setError(failure?.message || "Die Einladungen konnten nicht geladen werden.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [adapter, inbox, viewer]);

  async function createDrive(event) {
    event.preventDefault();
    if (busy || created || !name.trim() || !email.trim()) return;
    setBusy("create");
    setError("");
    setNotice("");
    try {
      const result = await adapter.createNetworkDrive({ name: name.trim(), inviteEmail: email.trim(), permission });
      if (adapter.getViewer() !== viewer) return;
      setCreated(result);
      setNotice(`Beispiel-Einladung für ${result.invitation?.recipientEmail || email.trim()} erstellt. Die Festplatte erscheint beim Mitglied erst nach seiner Zustimmung.`);
      await callbacksRef.current.onChanged?.();
    } catch (failure) {
      if (adapter.getViewer() === viewer) setError(failure?.message || "Die Netzwerkfestplatte konnte nicht erstellt werden.");
    } finally {
      if (adapter.getViewer() === viewer) setBusy("");
    }
  }

  async function respond(invitation, response) {
    if (busy || invitation.status !== "pending") return;
    setBusy(invitation.id);
    setError("");
    setNotice("");
    try {
      const updated = await adapter.respondToInvitation(invitation.id, response);
      if (adapter.getViewer() !== viewer) return;
      setInvitations((items) => items.map((item) => item.id === invitation.id ? updated : item));
      setNotice(response === "accept"
        ? `„${invitation.driveName}“ ist jetzt in deinem Arbeitsplatz sichtbar.`
        : `Die Einladung zu „${invitation.driveName}“ wurde abgelehnt.`);
      await callbacksRef.current.onChanged?.();
    } catch (failure) {
      if (adapter.getViewer() === viewer) setError(failure?.message || "Die Einladung konnte nicht beantwortet werden.");
    } finally {
      if (adapter.getViewer() === viewer) setBusy("");
    }
  }

  return createPortal(<div className="member-connections-overlay" onPointerDown={(event) => { if (event.target === event.currentTarget && !busy) onClose?.(); }}>
    <section className="member-connections-dialog member-network-drive-dialog" role="dialog" aria-modal="true" aria-label={title} ref={dialogRef}>
      <header className="member-connections-header">
        <div><small>GEMEINSAMER DATEISPEICHER</small><h2>{title}</h2></div>
        <button type="button" className="member-connections-close" aria-label="Netzwerkfestplatten schließen" ref={closeRef} onClick={onClose}>×</button>
      </header>
      <div className="member-connections-content member-network-drive-content">
        <p className="member-network-viewer">Beispielkonto: <strong>{viewer}</strong></p>
        {error && <div className="member-network-message is-error" role="alert">{error}</div>}
        {notice && <div className="member-network-message is-success" role="status">{notice}</div>}
        {inbox ? <>
          {loading ? <p role="status">Einladungen werden geladen …</p> : invitations.length ? <div className="member-network-invitations">
            {invitations.map((invitation) => <article className="member-network-invitation" key={invitation.id} aria-label={`Einladung ${invitation.driveName}`}>
              <div className="member-network-invitation-heading"><NetworkDriveIcon /><h3>{invitation.driveName}</h3><span className={`member-network-invitation-status is-${invitation.status}`}>{STATUS_LABELS[invitation.status] || invitation.status}</span></div>
              <p><strong>{invitation.ownerEmail}</strong> möchte diese Netzwerkfestplatte mit dir teilen.</p>
              <p className="member-network-shared-note">Gemeinsam genutzter Speicher · Dateien werden nicht dupliziert.</p>
              <dl><div><dt>Für</dt><dd>{invitation.recipientEmail}</dd></div><div><dt>Berechtigung</dt><dd>{permissionLabel(invitation.permission)}</dd></div></dl>
              {invitation.status === "pending" && <div className="member-network-actions">
                <button type="button" className="member-connection-primary" disabled={Boolean(busy)} onClick={() => respond(invitation, "accept")}>{busy === invitation.id ? "Bitte warten …" : "Annehmen"}</button>
                <button type="button" className="member-network-secondary" disabled={Boolean(busy)} onClick={() => respond(invitation, "decline")}>Ablehnen</button>
              </div>}
            </article>)}
          </div> : <div className="member-network-empty"><NetworkDriveIcon /><strong>Keine Einladungen</strong><p>Neue Freigaben erscheinen hier als Nachricht. Erst mit deiner Zustimmung wird die Festplatte verbunden.</p></div>}
        </> : created ? <div className="member-network-created">
          <NetworkDriveIcon /><h3>{created.drive?.name || name.trim()}</h3>
          <p>Die Netzwerkfestplatte ist für dich verfügbar. Die Beispiel-Einladung wartet auf die Zustimmung des Mitglieds.</p>
          <button type="button" className="member-connection-primary" onClick={onClose}>Fertig</button>
        </div> : <form className="member-network-create-form" autoComplete="off" onSubmit={createDrive}>
          <p>Erstelle eine Netzwerkfestplatte und lade ein Bonni-Mitglied über seine E-Mail-Adresse ein.</p>
          <p className="member-network-shared-note">Gemeinsam genutzter Speicher · Dateien werden nicht dupliziert.</p>
          <label>Name der Festplatte<input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} placeholder="Gemeinsame Dateien" maxLength={100} required disabled={Boolean(busy)} /></label>
          <label>E-Mail-Adresse des Bonni-Mitglieds<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="mitglied@example.org" autoCapitalize="none" spellCheck={false} required disabled={Boolean(busy)} /></label>
          <label>Berechtigung<select value={permission} onChange={(event) => setPermission(event.target.value)} disabled={Boolean(busy)}><option value="read">Lesen</option><option value="write">Lesen &amp; Schreiben</option></select></label>
          <div className="member-network-message">Das Mitglied erhält eine Einladung. Die Festplatte erscheint erst nach seiner Zustimmung in seinem Arbeitsplatz.</div>
          <button type="submit" className="member-connection-primary" disabled={Boolean(busy) || !name.trim() || !email.trim()}>{busy ? "Wird erstellt …" : "Beispiel-Einladung senden"}</button>
        </form>}
      </div>
      <footer className="member-connections-footer">Beispieldaten · Keine echte Nachricht versendet</footer>
    </section>
  </div>, document.body);
}
