import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import MemberSmbConnectionForm from "./MemberSmbConnectionForm.jsx";
import MemberNextcloudConnectionForm from "./MemberNextcloudConnectionForm.jsx";
import MemberTransferConnectionForm from "./MemberTransferConnectionForm.jsx";
import MemberWebdavConnectionForm from "./MemberWebdavConnectionForm.jsx";
import MemberCloudConnectionForm from "./MemberCloudConnectionForm.jsx";
import MemberLocalFolderConnectionForm from "./MemberLocalFolderConnectionForm.jsx";
import MemberUsbConnectionForm from "./MemberUsbConnectionForm.jsx";
import "./MemberConnectionsDialog.css";

export const PROVIDERS = [
  { id: "network", name: "Computer/Netzwerk (SMB)", kind: "network", color: "#68b786" },
  { id: "usb", name: "USB Drive", kind: "local", action: "USB-Laufwerk auswählen", color: "#f6ba31" },
  { id: "app", name: "App Folder", kind: "local", action: "App-Ordner auswählen", color: "#5ba9f1" },
  { id: "icloud", name: "iCloud Folder", kind: "local", action: "iCloud-Ordner auswählen", color: "#f19153" },
  { id: "dropbox", name: "Dropbox", kind: "oauth", action: "Mit Dropbox anmelden", color: "#539cff" },
  { id: "onedrive", name: "OneDrive", kind: "oauth", action: "Mit Microsoft anmelden", color: "#55b6f0" },
  { id: "box", name: "Box", kind: "oauth", action: "Mit Box anmelden", color: "#50b7e9" },
  { id: "google", name: "Google Drive", kind: "oauth", action: "Mit Google anmelden", color: "#66c090" },
  { id: "webdav", name: "WebDAV", kind: "webdav", color: "#72bb86" },
  { id: "nextcloud", name: "Nextcloud", kind: "webdav", color: "#51b5f1" },
  { id: "ftp", name: "FTP / SFTP", kind: "ftp", color: "#6cd4e5" },
  { id: "ipad", name: "Mobilgeräte", kind: "local", action: "Gerät auswählen", color: "#56c7e9" },
];

export function ProviderIcon({ provider }) {
  const { id } = provider;
  return <svg viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" style={{ color: provider.color }} aria-hidden="true">
    {id === "network" ? <><rect x="7" y="9" width="50" height="34" rx="4" /><path d="M8 36h48M27 44v9m10-9v9M20 55h24" /></>
      : id === "usb" ? <><path d="M32 52V10m0 0-6 8m6-8 6 8M32 40 17 29v-8m15 12 15-10v-8" /><circle cx="32" cy="53" r="6" fill="currentColor" stroke="none" /><circle cx="17" cy="18" r="5" fill="currentColor" stroke="none" /><path d="M42 8h10v10H42z" fill="currentColor" stroke="none" /></>
        : id === "dropbox" ? <g fill="currentColor" stroke="none"><path d="m18 9 14 9-14 9-14-9zm28 0 14 9-14 9-14-9zM18 29l14 9-14 9-14-9zm28 0 14 9-14 9-14-9zM18 49l14 9 14-9-14-9z" /></g>
          : id === "google" ? <g stroke="none"><path d="M26 7h15L60 42H44z" fill="#eabb3c" /><path d="M26 7 5 43l9 15 21-36z" fill="#50b77a" /><path d="M5 43h55l-9 15H14z" fill="#4c99ec" /></g>
            : id === "nextcloud" ? <><circle cx="32" cy="32" r="13" /><circle cx="9" cy="32" r="7" /><circle cx="55" cy="32" r="7" /><path d="M16 32h3m26 0h3" /></>
              : id === "box" ? <text x="3" y="43" fontSize="37" fontFamily="Arial, sans-serif" fontWeight="600" fill="currentColor" stroke="none">box</text>
                : id === "icloud" || id === "onedrive" ? <><path d="M17 48a12 12 0 0 1-3-24 18 18 0 0 1 34-1 13 13 0 0 1 2 25Z" fill={id === "onedrive" ? "currentColor" : "none"} fillOpacity=".18" /><path d="M17 27a17 17 0 0 1 12 3m-7 12c12-12 21-14 31-10" opacity=".55" /></>
                  : id === "ipad" ? <><rect x="15" y="5" width="34" height="54" rx="5" /><path d="M22 11h20M29 52h6m-12-24a14 14 0 0 1 18 0m-14 6a8 8 0 0 1 10 0" /><circle cx="32" cy="40" r="1" /></>
                    : <><path d="M6 20v33a3 3 0 0 0 3 3h46a3 3 0 0 0 3-3V20a3 3 0 0 0-3-3H29l-6-7H9a3 3 0 0 0-3 3v7h52" fill="currentColor" fillOpacity=".12" />
                      {id === "webdav" ? <><circle cx="36" cy="38" r="12" /><path d="M24 38h24m-12-12c-6 5-6 19 0 24m0-24c6 5 6 19 0 24" /></>
                        : id === "ftp" ? <text x="14" y="43" fontSize="17" fontFamily="Arial, sans-serif" fontWeight="700" fill="currentColor" stroke="none">FTP</text> : null}
                    </>}
  </svg>;
}

function ConnectionForm({ provider }) {
  const [connectionType, setConnectionType] = useState("ftps");
  const [customPort, setCustomPort] = useState(null);
  const protocol = ["webdav", "ftp", "network"].includes(provider.kind);
  const hostBased = provider.kind === "ftp";
  return <form className="member-connection-form" autoComplete="off" onSubmit={(event) => event.preventDefault()}>
    <label>Name<input name="connection-name" defaultValue={provider.name} placeholder="Name der Verbindung" /></label>
    {protocol && <>
      <label>{hostBased ? "Server" : provider.kind === "network" ? "Netzwerkadresse" : "Server-Adresse"}
        <input name="connection-address" type={hostBased || provider.kind === "network" ? "text" : "url"}
          placeholder={hostBased ? "server.beispiel.de" : provider.kind === "network" ? "smb://server/freigabe" : "https://cloud.beispiel.de"} autoCapitalize="none" spellCheck={false} />
      </label>
      {hostBased && <label>Protokoll<select name="connection-protocol" value={connectionType} onChange={event => setConnectionType(event.target.value)}><option value="ftps">FTPS (TLS)</option><option value="sftp">SFTP (SSH)</option><option value="ftp">FTP</option></select></label>}
      {hostBased && <label>Port<input name="connection-port" type="number" min="1" max="65535" value={customPort ?? (connectionType === "sftp" ? "22" : "21")} onChange={event => setCustomPort(event.target.value)} /></label>}
      <label>Benutzername<input name="connection-user" autoComplete="off" autoCapitalize="none" spellCheck={false} /></label>
      <label>{provider.id === "nextcloud" ? "App-Passwort" : "Passwort"}<input name="connection-password" type="password" autoComplete="new-password" /></label>
      <label>Ordner (optional)<input name="connection-folder" placeholder="/" spellCheck={false} /></label>
    </>}
    {provider.kind === "oauth" && <p>Melde dich bei {provider.name} an und wähle anschließend den gewünschten Ordner.</p>}
    {provider.kind === "local" && <p>Wähle den Ordner oder das Gerät aus, auf das diese Verbindung zugreifen soll.</p>}
    <div className="member-connection-preview" role="note">Einrichtungsvorschau · Noch nicht verbunden. Anmeldung, Verbindungstest und Speichern sind noch nicht angebunden.</div>
    <button className="member-connection-primary" type="button" disabled>{provider.action || "Verbinden"}</button>
  </form>;
}

export default function MemberConnectionsDialog({ token, onClose, onConnected, onChanged, onNextcloudConnected, onNextcloudChanged, onTransferConnected, onTransferChanged, onWebdavConnected, onWebdavChanged, onCloudConnected, onCloudChanged, onUsbConnected, onUsbChanged, onLocalConnected, onLocalChanged, onImportLocalFolder, ownerKey, sessionKey,
  smbConnections = [], nextcloudConnections = [], transferConnections = [], webdavConnections = [], cloudConnections = [], usbConnections = [], localConnections = [], sharedEntries = [], sharedLoaded = true, connectionsLoading = false, connectionsError = "",
  onOpenSmbConnection, onOpenNextcloudConnection, onOpenTransferConnection, onOpenWebdavConnection, onOpenCloudConnection, onOpenUsbConnection, onOpenLocalConnection, onOpenBonniShare, initialTab = "mine" }) {
  const [selectedId, setSelectedId] = useState("");
  const [tab, setTab] = useState(() => ["shares", "new"].includes(initialTab) ? initialTab : "mine");
  const tabsId = useId();
  const tabs = [["mine", "Meine Verbindungen"], ["shares", "Bonni-Freigaben"], ["new", "Neue Verbindungen"]];
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const provider = PROVIDERS.find((entry) => entry.id === selectedId);
  const saved = [
    ...(Array.isArray(smbConnections) ? smbConnections : []).map(connection => ({ connection, provider: PROVIDERS[0], open: onOpenSmbConnection })),
    ...(Array.isArray(nextcloudConnections) ? nextcloudConnections : []).map(connection => ({ connection, provider: PROVIDERS.find(entry => entry.id === "nextcloud"), open: onOpenNextcloudConnection })),
    ...(Array.isArray(transferConnections) ? transferConnections : []).map(connection => ({ connection, provider: PROVIDERS.find(entry => entry.id === "ftp"), open: onOpenTransferConnection })),
    ...(Array.isArray(webdavConnections) ? webdavConnections : []).map(connection => ({ connection, provider: PROVIDERS.find(entry => entry.id === "webdav"), open: onOpenWebdavConnection })),
    ...(Array.isArray(cloudConnections) ? cloudConnections : []).map(connection => ({ connection, provider: PROVIDERS.find(entry => entry.id === connection.provider), open: onOpenCloudConnection })),
    ...(Array.isArray(usbConnections) ? usbConnections : []).map(connection => ({ connection, provider: PROVIDERS.find(entry => entry.id === "usb"), open: onOpenUsbConnection })),
    ...(Array.isArray(localConnections) ? localConnections : []).map(connection => ({ connection, provider: PROVIDERS.find(entry => entry.id === (connection.kind === "icloud" ? "icloud" : "app")), open: onOpenLocalConnection })),
  ].filter(entry => entry.provider && typeof entry.connection?.id === "string" && typeof entry.connection?.name === "string");
  const shares = (Array.isArray(sharedEntries) ? sharedEntries : []).filter(entry => typeof entry?.id === "string" && typeof entry?.name === "string");
  function changeTab(next) { setSelectedId(""); setTab(next); }

  useEffect(() => { changeTab(["shares", "new"].includes(initialTab) ? initialTab : "mine"); }, [initialTab]);

  useEffect(() => {
    const previousFocus = document.activeElement;
    closeRef.current?.focus();
    function handleKey(event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current?.();
      } else if (event.key === "Tab") {
        const focusable = [...(dialogRef.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]') || [])]
          .filter((element) => element.getClientRects().length);
        const first = focusable[0];
        const last = focusable.at(-1);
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
  }, []);

  return createPortal(<div className="member-connections-overlay" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
    <section className="member-connections-dialog" role="dialog" aria-modal="true" aria-label="Verbinden" ref={dialogRef}>
      <header className="member-connections-header">
        <div><small>DATEISPEICHER</small><h2>{provider && tab === "new" ? provider.name : tab === "new" ? "Verbinden mit?" : "Verbindungen"}</h2></div>
        <button type="button" className="member-connections-close" aria-label="Verbindungen schließen" ref={closeRef} onClick={onClose}>×</button>
      </header>
      <div className="member-connections-tabs" role="tablist" aria-label="Verbindungsbereiche" onKeyDown={event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const index = tabs.findIndex(([key]) => key === tab), next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
          : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        changeTab(tabs[next][0]); event.currentTarget.querySelector(`[data-connections-tab="${tabs[next][0]}"]`)?.focus();
      }}>
        {tabs.map(([key, title]) => <button key={key} type="button" role="tab" data-connections-tab={key}
          id={`${tabsId}-tab-${key}`} aria-controls={`${tabsId}-panel-${key}`} aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
          onClick={() => changeTab(key)}>{title}</button>)}
      </div>
      <div className="member-connections-content" role="tabpanel" id={`${tabsId}-panel-${tab}`} aria-labelledby={`${tabsId}-tab-${tab}`}>
        {tab === "mine" ? <>
          {connectionsLoading && <p className="member-connections-status" role="status">Verbindungen werden geladen …</p>}
          {connectionsError && <p className="member-connections-status is-error" role="alert">{connectionsError}</p>}
          {saved.length ? <ul className="member-connections-saved">{saved.map(({ connection, provider: kind, open }) => <li key={`${kind.id}:${connection.id}`}>
            <button type="button" className="member-connections-saved-item" disabled={typeof open !== "function"}
              onClick={() => open?.(connection)} aria-label={`${connection.name} öffnen`}>
              <ProviderIcon provider={kind} /><span><strong>{connection.name}</strong><small>{kind.id === "network" ? "SMB" : kind.id === "ftp" ? ["ftp", "ftps", "sftp"].includes(connection.protocol) ? connection.protocol.toUpperCase() : "FTP / SFTP" : connection.storage === "browser" ? "App-Ordner in diesem Browser" : kind.name}{kind.id === "usb" ? " · Bonni-Server" : ""}{connection.available === false ? " · Nicht verfügbar" : ""}{connection.sessionOnly ? " · Dieses Gerät · Nur diese Anmeldung" : ""}{connection.reconnectRequired ? " · Erneute Anmeldung erforderlich" : ""}{typeof connection.server === "string" && connection.server ? ` · ${connection.server}` : ""}{connection.readOnly ? " · Nur lesen" : ""}</small></span><span aria-hidden="true">›</span>
            </button>{typeof open !== "function" && <p className="member-connections-status">Das Öffnen ist hier noch nicht verfügbar.</p>}
          </li>)}</ul> : !connectionsLoading && !connectionsError && <div className="member-connections-empty"><p>Du hast noch keine Verbindungen gespeichert.</p><button type="button" className="member-connection-primary" onClick={() => changeTab("new")}>Neue Verbindung einrichten</button></div>}
        </> : tab === "shares" ? <>
          {sharedLoaded === false ? <p className="member-connections-status" role="status">Bonni-Freigaben sind hier noch nicht geladen. Öffne sie im Arbeitsplatz.</p> : shares.length ? <ul className="member-connections-saved">{shares.map(folder => <li key={folder.id}><button type="button" className="member-connections-saved-item"
            disabled={typeof onOpenBonniShare !== "function"} onClick={() => onOpenBonniShare?.(folder)} aria-label={`${folder.name} öffnen`}>
            <ProviderIcon provider={{ id: "app", color: "#d8ad67" }} /><span><strong>{folder.name}</strong><small>Freigegebener Bonni-Ordner</small></span><span aria-hidden="true">›</span>
          </button></li>)}</ul> : <div className="member-connections-empty"><p>Für dich sind derzeit keine Bonni-Freigaben vorhanden.</p></div>}
        </> : provider ? <>
          <button type="button" className="member-connections-back" onClick={() => { setSelectedId(""); closeRef.current?.focus(); }}>← Zurück zur Auswahl</button>
          <div className="member-connections-selected" style={{ color: provider.color }}><ProviderIcon provider={provider} /><strong>{provider.name}</strong></div>
          {provider.id === "network" ? <MemberSmbConnectionForm token={token} onConnected={onConnected} onChanged={onChanged} />
            : provider.id === "nextcloud" ? <MemberNextcloudConnectionForm token={token} onConnected={onNextcloudConnected} onChanged={onNextcloudChanged} />
            : provider.id === "ftp" ? <MemberTransferConnectionForm token={token} onConnected={onTransferConnected} onChanged={onTransferChanged} />
            : provider.id === "webdav" ? <MemberWebdavConnectionForm token={token} onConnected={onWebdavConnected} onChanged={onWebdavChanged} />
            : provider.id === "usb" ? <MemberUsbConnectionForm token={token} onConnected={onUsbConnected} onChanged={onUsbChanged} />
            : provider.kind === "oauth" ? <MemberCloudConnectionForm key={provider.id} token={token} provider={provider.id} onConnected={onCloudConnected} onChanged={onCloudChanged} />
            : ["app", "icloud"].includes(provider.id) ? <MemberLocalFolderConnectionForm key={provider.id} ownerKey={ownerKey} sessionKey={sessionKey} kind={provider.id} onConnected={onLocalConnected || onLocalChanged} onImport={onImportLocalFolder} />
            : <ConnectionForm key={provider.id} provider={provider} />}
        </> : <div className="member-connections-grid" aria-label="Speicherdienste">
          {PROVIDERS.map((entry) => <button type="button" key={entry.id} className="member-connections-provider" onClick={() => setSelectedId(entry.id)} aria-label={entry.name}>
            <span style={{ color: entry.color }}><ProviderIcon provider={entry} /></span><strong>{entry.name}</strong>
          </button>)}
        </div>}
      </div>
      <footer className="member-connections-footer">{tab === "new" ? ["network", "nextcloud", "ftp", "webdav", "usb"].includes(provider?.id) ? "Die Verbindung wird erst nach erfolgreicher Prüfung gespeichert." : provider?.kind === "oauth" ? "Die Anmeldung erfolgt beim Anbieter. Zugangstoken bleiben geschützt auf dem Bonni-Server." : ["app", "icloud"].includes(provider?.id) ? "Diese Geräteordner bleiben auf deinem Gerät und gelten nur für diese Anmeldung." : "Einrichtungsvorschau · Weitere Anbieter sind noch nicht verbunden." : tab === "shares" ? "Hier findest du Bonni-Ordner, die mit dir geteilt wurden." : "Öffne eine gespeicherte Verbindung oder richte eine neue ein."}</footer>
    </section>
  </div>, document.body);
}
