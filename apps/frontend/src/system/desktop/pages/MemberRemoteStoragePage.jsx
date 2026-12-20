import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import ExplorerMenubar from "../views/file-storage/ExplorerMenubar.jsx";
import ExplorerItemsView from "../views/file-storage/ExplorerItemsView.jsx";
import MemberConnectionsDialog from "../views/file-storage/MemberConnectionsDialog.jsx";
import FolderTreeTrashButton from "../views/file-storage/FolderTreeTrashButton.jsx";
import ArchiveContextMenu from "../views/file-storage/ArchiveContextMenu.jsx";
import ProtectedFolderIcon from "../views/file-storage/ProtectedFolderIcon.jsx";
import CompactFolderTree from "../views/file-storage/CompactFolderTree.jsx";
import FileTypeIcon from "../views/file-storage/FileTypeIcon.jsx";
import { activatesExplorerEntry, explorerPathSeparator } from "../views/file-storage/explorerPreferences.js";
import { useExplorerViewMode, explorerViewMenuItems, explorerFileType, explorerSize, explorerModified } from "../views/file-storage/useExplorerViewMode.js";
import "../views/shared/MemberPageFrame.css";
import "../views/file-storage/MemberFileStorageView.css";
import "../views/file-storage/MemberRemoteStoragePage.css";

const bytes = (value, locale) => `${Number(value || 0).toLocaleString(locale === "en-GB" ? "en-GB" : "de-DE")} B`;
const date = (value, locale) => value ? new Date(value).toLocaleString(locale === "en-GB" ? "en-GB" : "de-DE") : "";

/** A real provider browser, isolated from the archive and all preview adapters. */
export default function MemberRemoteStoragePage(props) {
  const ownerKey = props.ownerKey ?? props.user?.accountId ?? props.user?.id ?? "";
  return <RemoteStorageSession key={JSON.stringify([props.provider.id, props.token, ownerKey, props.connectionId])} {...props} ownerKey={ownerKey} />;
}

function RemoteStorageSession({ provider, token, ownerKey, connectionId, initialPath = "", onOpenComputer, onOpenDocumentArchive, onOpenNewWindow,
  onOpenConnection, onConnectionsChanged, onOpenSmbConnection, onOpenNextcloudConnection, onOpenTransferConnection, onOpenWebdavConnection, onOpenCloudConnection, onOpenLocalConnection, onSmbConnectionsChanged, onNextcloudConnectionsChanged, onTransferConnectionsChanged, onWebdavConnectionsChanged, onCloudConnectionsChanged, onLocalConnectionsChanged, onImportLocalFolder, onOpenUsbConnection, onUsbConnectionsChanged,
  dialogConnections = {}, onOpenBonniShare, onOpenTrash, desktopPreferences, onDesktopPreferencesChange, onOpenFolderOptions }) {
  const api = useMemo(() => provider.createApi(token, { ownerKey }), [provider, token, ownerKey]);
  const CONTENT_CHANGED = provider.contentChanged;
  const sourceId = useId();
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [writeBlocked, setWriteBlocked] = useState(false);
  const [selectedPath, setSelectedPath] = useState(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [dialog, setDialog] = useState(null);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [context, setContext] = useState(null);
  const [driveExpanded, setDriveExpanded] = useState(true);
  const [rootFolders, setRootFolders] = useState(null);
  const [history, setHistory] = useState({ index: -1, length: 0 });
  const mounted = useRef(false), requests = useRef(new Set()), listingRequest = useRef(null), requestNumber = useRef(0);
  const navigation = useRef({ entries: [], index: -1 }), latch = useRef(false), currentPath = useRef("");
  const snapshotRef = useRef(snapshot), fileInput = useRef(null), urls = useRef(new Set());
  snapshotRef.current = snapshot;
  const openMode = desktopPreferences?.openMode || "double";
  const separator = explorerPathSeparator(desktopPreferences);
  const showFolders = desktopPreferences?.showFolderTree !== false;
  const [viewMode, setViewMode] = useExplorerViewMode(desktopPreferences, onDesktopPreferencesChange);
  const entries = snapshot?.entries || [];
  const visible = entries.filter(entry => entry.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const selected = entries.find(entry => entry.path === selectedPath);
  const canWrite = Boolean(snapshot && !snapshot.connection.readOnly && !loading && !busy && !writeBlocked);
  const supports = key => typeof snapshot?.capabilities?.[key] === "boolean" ? snapshot.capabilities[key]
    : provider.writeCapabilityDefaults?.[key] ?? (key === "folderDelete" ? provider.deleteDirectories : true);
  const canUpload = canWrite && supports("upload"), canRename = canWrite && supports("rename");
  const canDeleteDirectory = canWrite && supports("folderDelete");
  const protocolLabel = provider.id === "transfer" && snapshot?.connection.protocol ? snapshot.connection.protocol.toUpperCase() : provider.id === "cloud" ? ({ onedrive: "OneDrive", google: "Google Drive", dropbox: "Dropbox", box: "Box" })[snapshot?.connection.provider] || provider.label : provider.id === "local" && snapshot?.connection.storage === "browser" ? "App-Ordner in diesem Browser" : provider.label;
  const connectionName = snapshot?.connection.name || provider.defaultTitle || "Netzwerkfestplatte";
  const path = snapshot?.path || "";

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false; requestNumber.current++;
      for (const controller of requests.current) controller.abort();
      requests.current.clear();
      for (const url of urls.current) URL.revokeObjectURL(url);
      urls.current.clear();
    };
  }, []);

  const navigate = useCallback(async (nextPath, { historyIndex, refresh = false } = {}) => {
    let safePath;
    try { safePath = provider.path(nextPath); }
    catch (failure) {
      listingRequest.current?.abort(); requestNumber.current++;
      if (mounted.current) { setError(provider.error(failure)); setLoading(false); setWriteBlocked(true); }
      return false;
    }
    listingRequest.current?.abort();
    const controller = new AbortController(), request = ++requestNumber.current;
    listingRequest.current = controller; requests.current.add(controller);
    setLoading(true); setError(""); setNotice(""); setContext(null);
    try {
      const result = await api.entries(connectionId, safePath, { signal: controller.signal });
      if (!mounted.current || controller.signal.aborted || request !== requestNumber.current) return false;
      currentPath.current = safePath; setSnapshot(result); setWriteBlocked(false); setSelectedPath(null); setQuery(""); setDialog(null);
      if (!safePath) setRootFolders(result.entries.filter(entry => entry.type === "directory"));
      const state = navigation.current;
      if (Number.isInteger(historyIndex)) state.index = historyIndex;
      else if (!refresh && state.entries[state.index] !== safePath) {
        state.entries = [...state.entries.slice(0, state.index + 1), safePath]; state.index = state.entries.length - 1;
      }
      setHistory({ index: state.index, length: state.entries.length });
      return true;
    } catch (failure) {
      if (mounted.current && !controller.signal.aborted && request === requestNumber.current) {
        setError(provider.error(failure)); setWriteBlocked(true);
      }
      return false;
    } finally {
      requests.current.delete(controller);
      if (mounted.current && !controller.signal.aborted && request === requestNumber.current) setLoading(false);
    }
  }, [api, connectionId, provider]);

  useEffect(() => { void navigate(initialPath); }, [navigate, initialPath]);
  useEffect(() => {
    function changed(event) {
      if (event.detail?.connectionId === connectionId && event.detail?.ownerKey === ownerKey
        && event.detail?.sourceId !== sourceId && !latch.current) void navigate(currentPath.current, { refresh: true });
    }
    window.addEventListener(CONTENT_CHANGED, changed);
    return () => window.removeEventListener(CONTENT_CHANGED, changed);
  }, [navigate, connectionId, ownerKey, sourceId, CONTENT_CHANGED]);

  async function perform(task, success, { write = true, refresh = write } = {}) {
    if (latch.current || loading || !mounted.current) return false;
    if (write && (!snapshotRef.current || snapshotRef.current.connection.readOnly || writeBlocked)) {
      setError("Diese Netzwerkfestplatte ist derzeit nur lesbar."); return false;
    }
    latch.current = true; setBusy(true); setError(""); setNotice(""); setContext(null);
    const controller = new AbortController(); requests.current.add(controller);
    try {
      await task(controller.signal);
      if (!mounted.current || controller.signal.aborted) return false;
      setDialog(null);
      if (refresh) {
        window.dispatchEvent(new CustomEvent(CONTENT_CHANGED, { detail: { connectionId, ownerKey, sourceId } }));
        await navigate(currentPath.current, { refresh: true });
      }
      if (!mounted.current || controller.signal.aborted) return false;
      setNotice(success); return true;
    } catch (failure) {
      if (mounted.current && !controller.signal.aborted) {
        setError(provider.error(failure)); setNotice("");
        if (write) setWriteBlocked(true);
      }
      return false;
    } finally {
      requests.current.delete(controller);
      if (mounted.current) { latch.current = false; setBusy(false); }
    }
  }

  function openFolder(entry) {
    if (loading || busy || entry.unsupported || entry.type !== "directory") return;
    if (desktopPreferences?.folderMode === "new" && onOpenNewWindow) {
      onOpenNewWindow(provider.location(connectionId, entry.path));
    } else void navigate(entry.path);
  }

  function download(entry = selected) {
    if (!entry || entry.unsupported || entry.type !== "file") return;
    void perform(async signal => {
      const blob = await api.download(connectionId, entry.path, { signal, etag: entry.etag });
      if (!mounted.current || signal.aborted) return;
      const url = URL.createObjectURL(blob); urls.current.add(url);
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = entry.name;
      document.body.append(anchor); anchor.click(); anchor.remove();
      window.setTimeout(() => { if (urls.current.delete(url)) URL.revokeObjectURL(url); }, 1000);
    }, "Datei zum Herunterladen bereitgestellt.", { write: false, refresh: false });
  }

  function openEntry(entry) { if (entry.unsupported) return; if (entry.type === "directory") openFolder(entry); else download(entry); }
  function chooseAction(type, entry = selected) {
    if (type !== "mkdir" && (!entry || entry.unsupported || !["file", "directory"].includes(entry.type)) || !canWrite) return;
    if (type === "rename" && !canRename) return;
    if (type === "delete" && entry.type === "directory" && !canDeleteDirectory) {
      setError("Das Löschen von Ordnern ist für diese Verbindung noch nicht verfügbar."); return;
    }
    setDialog({ type, entry, name: type === "rename" ? entry.name : "" }); setContext(null);
  }

  async function uploadFiles(files) {
    if (!canUpload || !files.length) return;
    let uploads;
    try {
      const names = new Set(entries.map(entry => entry.name));
      uploads = [...files].map(file => {
        const target = provider.entryPath(path, file.name);
        if (names.has(file.name)) throw new Error("Name already exists");
        names.add(file.name);
        if (file.size > provider.maxUploadBytes) throw Object.assign(new Error("Zu groß"), { status: 413 });
        return { file, target };
      });
    } catch (failure) {
      setError(failure?.status === 413 ? provider.error(failure) : "Ein Dateiname ist ungültig oder bereits vorhanden. Bitte wähle einen freien Namen."); return;
    }
    await perform(async signal => {
      for (let index = 0; index < uploads.length; index++) {
        if (signal.aborted) return;
        setNotice(`Datei ${index + 1} von ${uploads.length} wird hochgeladen …`);
        await api.upload(connectionId, uploads[index].target, uploads[index].file, { signal });
      }
    }, `${uploads.length === 1 ? "Datei wurde" : "Dateien wurden"} in der Verbindung gespeichert.`);
  }

  function submitDialog(event) {
    event.preventDefault();
    if (!dialog || !canWrite || dialog.type === "rename" && !canRename || dialog.type === "delete" && dialog.entry.type === "directory" && !canDeleteDirectory) return;
    let target;
    try {
      if (dialog.type !== "delete") {
        target = provider.entryPath(path, dialog.name);
        if (entries.some(entry => (provider.opaquePaths ? entry.name === dialog.name : entry.path === target) && entry.path !== dialog.entry?.path)) {
          setError("Dieser Name ist bereits vorhanden."); return;
        }
      }
    } catch (failure) { setError(provider.error(failure)); return; }
    if (dialog.type === "mkdir") void perform(signal => api.mkdir(connectionId, target, { signal }), "Ordner wurde erstellt.");
    else if (dialog.type === "rename") {
      if (dialog.entry.path === target || provider.opaquePaths && dialog.entry.name === dialog.name) { setDialog(null); return; }
      void perform(signal => api.rename(connectionId, dialog.entry.path, target, { signal, etag: dialog.entry.etag }), "Eintrag wurde umbenannt.");
    } else void perform(signal => api.remove(connectionId, dialog.entry.path, dialog.entry.type, { signal, etag: dialog.entry.etag }),
      provider.deleteSuccess || (provider.id === "nextcloud" ? "Datei wurde in Nextcloud gelöscht." : "Eintrag wurde auf der Netzwerkfestplatte gelöscht."));
  }

  const newWindow = () => onOpenNewWindow?.(provider.location(connectionId, path));
  const toggleFolders = () => onDesktopPreferencesChange?.({ ...desktopPreferences, showFolderTree: !showFolders });
  const menus = [
    { id: "file", label: "Datei", items: [
      { id: "new-window", label: "Neues Fenster", disabled: !onOpenNewWindow || busy || loading, onSelect: newWindow },
      { id: "open", label: "Öffnen", disabled: !selected || busy || loading, onSelect: () => openEntry(selected) },
      { id: "mkdir", label: "Neuer Ordner …", disabled: !canWrite, onSelect: () => chooseAction("mkdir") },
      { id: "upload", label: "Dateien hochladen …", disabled: !canUpload, onSelect: () => fileInput.current?.click() },
      { id: "download", label: "Herunterladen", disabled: selected?.type !== "file" || busy || loading, onSelect: () => download() },
    ] },
    { id: "edit", label: "Bearbeiten", items: [
      { id: "rename", label: "Umbenennen …", disabled: !selected || !canRename, onSelect: () => chooseAction("rename") },
      { id: "delete", label: "Löschen …", disabled: !selected || !canWrite || selected.type === "directory" && !canDeleteDirectory, onSelect: () => chooseAction("delete") },
      { id: "copy", label: "Kopieren", disabled: true }, { id: "cut", label: "Ausschneiden", disabled: true },
      { id: "paste", label: "Einfügen", disabled: true },
      { id: "clear", label: "Auswahl aufheben", disabled: !selected || busy, onSelect: () => setSelectedPath(null) },
    ] },
    { id: "view", label: "Ansicht", items: [
      ...explorerViewMenuItems(viewMode, setViewMode),
    ] },
    { id: "extras", label: "Extras", items: [
      { id: "folder-options", label: "Ordneroptionen …", disabled: !onOpenFolderOptions, onSelect: onOpenFolderOptions },
      { id: "connect", label: "Verbinden", disabled: busy, onSelect: () => setConnectionsOpen(true) },
    ] },
  ];
  const pathTrail = provider.opaquePaths ? (snapshot?.trail || []).filter(part => part.path) : (path ? path.split("/").map((name,index,parts) => ({ name,path:parts.slice(0,index+1).join("/") })) : []);
  const treeFolders = rootFolders ?? (pathTrail.length ? [{ ...pathTrail[0], type: "directory" }] : entries.filter(entry => entry.type === "directory"));
  const loadTreeChildren = async (node, { signal }) => {
    const result = await api.entries(connectionId, provider.path(node.path), { signal });
    return result.entries.filter(entry => entry.type === "directory");
  };
  const entryButton = entry => <button type="button" className={`member-desktop-icon${selectedPath === entry.path ? " is-selected" : ""}`}
    aria-label={entry.unsupported ? `${entry.name} · Dieser Eintrag wird nicht unterstützt` : entry.type === "symlink" ? `${entry.name} · Verknüpfung wird nicht unterstützt` : `${entry.name} ${entry.type === "directory" ? "öffnen" : "herunterladen"}`} aria-pressed={selectedPath === entry.path}
    disabled={busy || loading || entry.type === "symlink" || entry.unsupported} title={`${entry.name}${entry.type === "file" ? ` · ${bytes(entry.size, desktopPreferences?.locale)}` : ""}`}
    onClick={event => { setSelectedPath(entry.path); if (activatesExplorerEntry(event, openMode)) openEntry(entry); }}
    onDoubleClick={event => { if (activatesExplorerEntry(event, openMode, "double")) openEntry(entry); }}
    onContextMenu={event => { event.preventDefault(); if (entry.type === "symlink" || entry.unsupported) return; setSelectedPath(entry.path); setContext({ entry, x: event.clientX, y: event.clientY }); }}
    onKeyDown={event => {
      if (event.key === "F2") { event.preventDefault(); chooseAction("rename", entry); }
      else if (event.key === "Delete") { event.preventDefault(); chooseAction("delete", entry); }
    }}>
    <span className="member-desktop-icon__art" aria-hidden="true">{entry.type === "directory" ? <ProtectedFolderIcon /> : entry.type === "symlink" ? "🔗" : <FileTypeIcon name={entry.name} mimeType={entry.mimeType || entry.contentType} /> }</span>
    <strong>{entry.name}</strong><small>{entry.type === "directory" ? "Ordner" : entry.type === "symlink" ? "Verknüpfung · nicht unterstützt" : bytes(entry.size, desktopPreferences?.locale)}</small>
    {entry.modifiedAt && <small>{date(entry.modifiedAt, desktopPreferences?.locale)}</small>}
  </button>;
  const knownConnections = kind => {
    const saved = dialogConnections[`${kind}Connections`] || [];
    return provider.id === kind && snapshot?.connection && !saved.some(connection => connection.id === connectionId)
      ? [...saved, snapshot.connection] : saved;
  };
  const unknownConnectionLists = !snapshot && !(dialogConnections.smbConnections?.length || dialogConnections.nextcloudConnections?.length || dialogConnections.transferConnections?.length || dialogConnections.webdavConnections?.length || dialogConnections.cloudConnections?.length || dialogConnections.localConnections?.length || dialogConnections.usbConnections?.length);

  return <section className={`member-page-frame member-file-storage member-remote-storage ${provider.className} is-windowed${desktopPreferences?.iconSize === "small" ? " has-small-icons" : ""}`}
    aria-label={provider.ariaLabel} {...{ [provider.connectionAttribute]: connectionId }} aria-busy={loading || busy}>
    <div className="member-file-storage-menu-row"><ExplorerMenubar menus={menus} resetKey={`${ownerKey}:${connectionId}:${path}`} />
      <label className="member-file-storage-search"><span aria-hidden="true">⌕</span><input type="search" placeholder="Suche" aria-label="Aktuellen Netzwerkordner durchsuchen"
        value={query} disabled={loading || busy} onChange={event => setQuery(event.target.value)} /></label></div>
    <div className="member-file-storage-toolbar">
      <button type="button" className="member-file-storage-tool" aria-label="Zurück" disabled={busy || loading || history.index <= 0}
        onClick={() => void navigate(navigation.current.entries[history.index - 1], { historyIndex: history.index - 1 })}>←<span className="member-file-storage-tool__label">Zurück</span></button>
      <button type="button" className="member-file-storage-tool" aria-label="Vor" disabled={busy || loading || history.index >= history.length - 1}
        onClick={() => void navigate(navigation.current.entries[history.index + 1], { historyIndex: history.index + 1 })}>→<span className="member-file-storage-tool__label">Vor</span></button>
      <span className="member-file-storage-address-label">Adresse</span>
      <nav className="member-file-storage-breadcrumb" aria-label="Netzwerkpfad">
        <button type="button" onClick={onOpenComputer} disabled={!onOpenComputer || busy}>Arbeitsplatz</button><span aria-hidden="true">{separator}</span>
        <button type="button" onClick={() => void navigate("")} disabled={busy}>{connectionName}</button>
        {pathTrail.map((part, index) => <span className="member-file-storage-breadcrumb__part" key={index}><span aria-hidden="true">{separator}</span>
          <button type="button" onClick={() => void navigate(part.path)} disabled={busy}>{part.name}</button></span>)}
      </nav>
    </div>
    <div className={`member-file-storage-workspace${showFolders ? " has-folder-tree" : ""}`}>
      {showFolders && <nav className="member-file-storage-tree" aria-label="Ordner">
        <h3 className="member-file-storage-tree__title">Ordner</h3>
        <button type="button" aria-label="Dokumentenablage anzeigen" onClick={onOpenDocumentArchive} disabled={!onOpenDocumentArchive || busy}>
          <ProtectedFolderIcon locked /><span>Dokumentenablage</span>
        </button>
        <button type="button" aria-label="Arbeitsplatz anzeigen" onClick={onOpenComputer} disabled={!onOpenComputer || busy}>▣ Arbeitsplatz</button>
        <div className="member-file-storage-tree-row"><button type="button" className="member-file-storage-tree-toggle" aria-label={`${connectionName} ${driveExpanded ? "reduzieren" : "erweitern"}`}
          aria-expanded={driveExpanded} onClick={() => setDriveExpanded(value => !value)}>{driveExpanded ? "−" : "+"}</button>
          <button type="button" disabled={busy} onClick={() => void navigate("")}><span aria-hidden="true">▰</span>{connectionName}</button></div>
        {driveExpanded && <div className="member-file-storage-tree-group" role="group" aria-label={connectionName}>
          <CompactFolderTree nodes={treeFolders.map(node => ({ ...node, disabled: busy || loading || node.disabled === true }))}
            scopeKey={`${provider.id}:${ownerKey}:${connectionId}`} selectedKey={path}
            onOpen={node => { if (!busy && !loading) openFolder(node); }} loadChildren={loadTreeChildren} />
        </div>}
        <FolderTreeTrashButton onOpenTrash={onOpenTrash} />
      </nav>}
      <div className="member-page-frame__content member-file-storage__content member-remote-storage__content">
        <div className="member-remote-storage__status"><strong>{connectionName}</strong>{!snapshot && <span>{error || !loading ? "Nicht geladen" : "Verbindung wird geprüft"}</span>}</div>
        {error && <div className="member-remote-storage__error" role="alert"><p>{error}</p><button type="button" disabled={busy || loading} onClick={() => void navigate(currentPath.current, { refresh: true })}>Ordner erneut laden</button></div>}
        {notice && <p className="member-remote-storage__notice" role="status">{notice}</p>}
        {loading && <p role="status">Netzwerkordner wird geladen …</p>}
        {dialog && <form className="member-remote-storage__form" role="dialog" aria-modal="false" aria-label={dialog.type === "delete" ? "Netzwerkeintrag löschen" : dialog.type === "rename" ? "Netzwerkeintrag umbenennen" : "Netzwerkordner erstellen"} onSubmit={submitDialog}>
          <h3>{dialog.type === "delete" ? provider.permanentDelete ? "Eintrag endgültig löschen?" : `Datei in ${provider.label} löschen?` : dialog.type === "rename" ? "Eintrag umbenennen" : "Neuer Ordner"}</h3>
          {dialog.type === "delete" ? <p>{provider.permanentDelete
            ? typeof provider.permanentDeleteNotice === "function" ? provider.permanentDeleteNotice(dialog.entry.name) : `„${dialog.entry.name}“ wird direkt auf der Netzwerkfestplatte gelöscht. Ordner können nur gelöscht werden, wenn sie leer sind. Der Bonni-Papierkorb wird dabei nicht verwendet.`
            : typeof provider.deleteNotice === "function" ? provider.deleteNotice(dialog.entry.name) : provider.deleteNotice || `„${dialog.entry.name}“ wird in ${provider.label} gelöscht. Der Bonni-Papierkorb wird dabei nicht verwendet. Es gelten die Papierkorb-Einstellungen des ${provider.label}-Servers.`}</p>
            : <label>Name<input autoFocus required maxLength={255} value={dialog.name} disabled={busy} onChange={event => setDialog(current => ({ ...current, name: event.target.value }))} /></label>}
          <div><button type="submit" disabled={!canWrite || dialog.type === "rename" && !canRename || dialog.type === "delete" && dialog.entry.type === "directory" && !canDeleteDirectory || dialog.type !== "delete" && !dialog.name.trim()}>{dialog.type === "delete" ? provider.permanentDelete ? "Endgültig löschen" : "Löschen" : "Speichern"}</button>
            <button type="button" disabled={busy} onClick={() => setDialog(null)}>Abbrechen</button></div>
        </form>}
        <input hidden ref={fileInput} type="file" multiple aria-label="Dateien auf Netzwerkfestplatte hochladen" disabled={!canUpload}
          onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ""; void uploadFiles(files); }} />
        {snapshot && !loading && <ExplorerItemsView viewMode={viewMode} ownerKey={ownerKey} folderKey={`${provider.id}:${connectionId}:${path}`} arrangeable={false}
          ariaLabel="Netzwerkordner und Dateien" items={visible.map(entry => ({
            id: entry.path, title: entry.name, content: entryButton(entry),
            typeLabel: entry.type === "directory" ? "Ordner" : entry.type === "symlink" ? "Verknüpfung" : explorerFileType(entry.name),
            sizeLabel: entry.type === "file" ? explorerSize(entry.size, desktopPreferences?.locale) : "—",
            modifiedLabel: explorerModified(entry.modifiedAt, desktopPreferences?.locale),
          }))} />}
        {snapshot && !loading && !visible.length && <p className="member-remote-storage__empty">{query.trim() ? "Keine passenden Einträge in diesem Ordner." : "Dieser Netzwerkordner ist leer."}</p>}
      </div>
    </div>
    <footer className="member-file-storage-taskbar"><span>{snapshot ? `${entries.length} Einträge · ${protocolLabel}` : `${provider.label}-Verbindung`}</span></footer>
    {context && <ArchiveContextMenu x={context.x} y={context.y} label="Netzwerkeintrag" onClose={() => setContext(null)} items={[
      { id: "open", label: context.entry.type === "directory" ? "Öffnen" : "Herunterladen", disabled: busy || loading, action: () => openEntry(context.entry) },
      { id: "rename", label: "Umbenennen …", disabled: !canRename, action: () => chooseAction("rename", context.entry) },
      { id: "delete", label: "Löschen …", disabled: !canWrite || context.entry.type === "directory" && !canDeleteDirectory, action: () => chooseAction("delete", context.entry) },
    ]} />}
    {connectionsOpen && <MemberConnectionsDialog token={token} onClose={() => setConnectionsOpen(false)}
      smbConnections={knownConnections("smb")} nextcloudConnections={knownConnections("nextcloud")} transferConnections={knownConnections("transfer")} webdavConnections={knownConnections("webdav")} cloudConnections={knownConnections("cloud")} usbConnections={knownConnections("usb")} localConnections={knownConnections("local")} ownerKey={ownerKey} sessionKey={token} onImportLocalFolder={() => { setConnectionsOpen(false); onImportLocalFolder?.(); }} sharedEntries={dialogConnections.sharedEntries || []}
      sharedLoaded={dialogConnections.sharedLoaded === true}
      connectionsLoading={unknownConnectionLists && loading}
      connectionsError={unknownConnectionLists && !loading ? "Gespeicherte Verbindungen sind hier noch nicht geladen. Öffne sie im Arbeitsplatz." : ""}
      onOpenSmbConnection={connection => { setConnectionsOpen(false); (onOpenSmbConnection || (provider.id === "smb" ? onOpenConnection : null))?.(connection); }}
      onOpenNextcloudConnection={connection => { setConnectionsOpen(false); (onOpenNextcloudConnection || (provider.id === "nextcloud" ? onOpenConnection : null))?.(connection); }}
      onOpenTransferConnection={connection => { setConnectionsOpen(false); (onOpenTransferConnection || (provider.id === "transfer" ? onOpenConnection : null))?.(connection); }}
      onOpenWebdavConnection={connection => { setConnectionsOpen(false); (onOpenWebdavConnection || (provider.id === "webdav" ? onOpenConnection : null))?.(connection); }}
      onOpenUsbConnection={connection => { setConnectionsOpen(false); (onOpenUsbConnection || (provider.id === "usb" ? onOpenConnection : null))?.(connection); }}
      onUsbConnected={connection => { onUsbConnectionsChanged?.(); setConnectionsOpen(false); (onOpenUsbConnection || (provider.id === "usb" ? onOpenConnection : null))?.(connection); }}
      onUsbChanged={() => { onUsbConnectionsChanged?.(); if (provider.id === "usb") void navigate(path, { refresh: true }); }}
      onOpenCloudConnection={connection => { setConnectionsOpen(false); (onOpenCloudConnection || (provider.id === "cloud" ? onOpenConnection : null))?.(connection); }}
      onOpenLocalConnection={connection => { setConnectionsOpen(false); (onOpenLocalConnection || (provider.id === "local" ? onOpenConnection : null))?.(connection); }}
      onOpenBonniShare={folder => { setConnectionsOpen(false); onOpenBonniShare?.(folder); }}
      onConnected={connection => {
      (onSmbConnectionsChanged || (provider.id === "smb" ? onConnectionsChanged : null))?.(); setConnectionsOpen(false);
      (onOpenSmbConnection || (provider.id === "smb" ? onOpenConnection : null))?.(connection);
    }} onNextcloudConnected={connection => {
      (onNextcloudConnectionsChanged || (provider.id === "nextcloud" ? onConnectionsChanged : null))?.(); setConnectionsOpen(false);
      (onOpenNextcloudConnection || (provider.id === "nextcloud" ? onOpenConnection : null))?.(connection);
    }} onTransferConnected={connection => {
      (onTransferConnectionsChanged || (provider.id === "transfer" ? onConnectionsChanged : null))?.(); setConnectionsOpen(false);
      (onOpenTransferConnection || (provider.id === "transfer" ? onOpenConnection : null))?.(connection);
    }} onWebdavConnected={connection => {
      (onWebdavConnectionsChanged || (provider.id === "webdav" ? onConnectionsChanged : null))?.(); setConnectionsOpen(false);
      (onOpenWebdavConnection || (provider.id === "webdav" ? onOpenConnection : null))?.(connection);
    }} onCloudConnected={connection => {
      (onCloudConnectionsChanged || (provider.id === "cloud" ? onConnectionsChanged : null))?.(); setConnectionsOpen(false);
      (onOpenCloudConnection || (provider.id === "cloud" ? onOpenConnection : null))?.(connection);
    }} onLocalConnected={connection => {
      onLocalConnectionsChanged?.(); setConnectionsOpen(false); (onOpenLocalConnection || (provider.id === "local" ? onOpenConnection : null))?.(connection);
    }} onChanged={() => { (onSmbConnectionsChanged || (provider.id === "smb" ? onConnectionsChanged : null))?.(); if (provider.id === "smb") void navigate(path, { refresh: true }); }}
      onNextcloudChanged={() => { (onNextcloudConnectionsChanged || (provider.id === "nextcloud" ? onConnectionsChanged : null))?.(); if (provider.id === "nextcloud") void navigate(path, { refresh: true }); }}
      onTransferChanged={() => { (onTransferConnectionsChanged || (provider.id === "transfer" ? onConnectionsChanged : null))?.(); if (provider.id === "transfer") void navigate(path, { refresh: true }); }}
      onWebdavChanged={() => { (onWebdavConnectionsChanged || (provider.id === "webdav" ? onConnectionsChanged : null))?.(); if (provider.id === "webdav") void navigate(path, { refresh: true }); }}
      onCloudChanged={() => { (onCloudConnectionsChanged || (provider.id === "cloud" ? onConnectionsChanged : null))?.(); if (provider.id === "cloud") void navigate(path, { refresh: true }); }}
      onLocalChanged={onLocalConnectionsChanged} />}
  </section>;
}
