import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ExplorerMenubar from "../views/file-storage/ExplorerMenubar.jsx";
import ExplorerItemsView from "../views/file-storage/ExplorerItemsView.jsx";
import { useExplorerViewMode, explorerViewMenuItems, explorerFileType, explorerSize, explorerModified } from "../views/file-storage/useExplorerViewMode.js";
import MemberConnectionsDialog, { ProviderIcon, PROVIDERS } from "../views/file-storage/MemberConnectionsDialog.jsx";
import MemberNetworkDriveDialog from "../views/file-storage/MemberNetworkDriveDialog.jsx";
import FolderTreeTrashButton from "../views/file-storage/FolderTreeTrashButton.jsx";
import CompactFolderTree from "../views/file-storage/CompactFolderTree.jsx";
import FileTypeIcon from "../views/file-storage/FileTypeIcon.jsx";
import ProtectedFolderIcon from "../views/file-storage/ProtectedFolderIcon.jsx";
import { activatesExplorerEntry, explorerPathSeparator, openExplorerFolder } from "../views/file-storage/explorerPreferences.js";
import "../views/shared/MemberPageFrame.css";
import "../views/file-storage/MemberFileStorageView.css";
import "../views/file-storage/MemberStoragePreviewPage.css";

const keyOf = (entry) => `${entry.driveId}:${entry.id}`;
const bytes = (value, locale) => {
  const amount = Number(value || 0), small = amount < 1024;
  return `${(small ? amount : amount / 1024).toLocaleString(locale === "en-GB" ? "en-GB" : "de-DE", { minimumFractionDigits: small ? 0 : 1, maximumFractionDigits: small ? 0 : 1 })} ${small ? "B" : "KB"}`;
};
const locationKey = (location) => location ? `${location.driveId}:${location.folderId || ""}` : "computer";
const errorText = (error) => error?.message || "Die Aktion konnte nicht ausgeführt werden.";

function StorageIcon({ drive, type, name, mimeType, originalName }) {
  if (!drive && type !== "folder") return <FileTypeIcon name={name} mimeType={mimeType} originalName={originalName} />;
  if (drive && !["local", "member-local"].includes(drive.id) && !["local", "disk", "filesystem"].includes(drive.provider)) {
    const provider = PROVIDERS.find((item) => item.id === drive.provider) || { id: drive.provider, color: "#d8b576" };
    return <span style={{ color: provider.color }}><ProviderIcon provider={provider} /></span>;
  }
  return <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {drive ? <><rect x="5" y="9" width="38" height="30" rx="4" /><path d="M5 29h38M12 34h15" /><circle cx="36" cy="34" r="1" /></>
      : type === "folder" ? <path d="M5 13h14l4 5h20v22H5Zm0 5V9h14l4 4h15v5" />
        : <><path d="M12 5h17l8 9v29H12Z" /><path d="M29 5v10h8M18 23h13m-13 6h13m-13 6h9" /></>}
  </svg>;
}

function PreviewDialog({ title, children, actions, onClose }) {
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    function key(event) {
      if (event.key === "Escape") {
        event.preventDefault(); event.stopPropagation(); onCloseRef.current?.();
      } else if (event.key === "Tab") {
        const nodes = [...dialogRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')];
        const first = nodes[0], last = nodes.at(-1);
        if (event.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
      }
    }
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("keydown", key, true); if (previous?.isConnected) previous.focus(); };
  }, []);
  return createPortal(<div className="member-storage-preview-dialog-backdrop">
    <section className="member-storage-preview-dialog" role={actions ? "alertdialog" : "dialog"} aria-modal="true" aria-label={title} ref={dialogRef}>
      <header className="member-storage-preview-dialog-header"><h2>{title}</h2><button type="button" ref={closeRef} onClick={onClose} aria-label={`${title} schließen`}>×</button></header>
      <div className="member-storage-preview-dialog-body">{children}</div>
      {actions && <footer className="member-storage-preview-dialog-actions">{actions}</footer>}
    </section>
  </div>, document.body);
}

export default function MemberStoragePreviewPage({ adapter, initialLocation = null, windowId = "", sharedClipboard,
  onClipboardChange, workspaceRevision, viewerRevision = 0, onWorkspaceChange, onViewerChange,
  onOpenNewWindow, onOpenTrash, onOpenDocumentArchive, desktopPreferences, onDesktopPreferencesChange, onOpenFolderOptions }) {
  const scopeRef = useRef(null);
  const initialAdapterRef = useRef(adapter);
  const initialViewerRevisionRef = useRef(viewerRevision);
  const observedWorkspaceRevisionRef = useRef(workspaceRevision?.version);
  const navigationRef = useRef({ entries: [null], index: 0 });
  const requestRef = useRef(0);
  const searchRequestRef = useRef(0);
  const [drives, setDrives] = useState([]);
  const [members, setMembers] = useState([]);
  const [viewer, setViewer] = useState("");
  const [invitations, setInvitations] = useState([]);
  const [location, setLocation] = useState(null);
  const [historyIndex, setHistoryIndex] = useState(0);
  const [entries, setEntries] = useState([]);
  const [treeEntries, setTreeEntries] = useState({});
  const [expandedDrives, setExpandedDrives] = useState(new Set());
  const [computerExpanded, setComputerExpanded] = useState(true);
  const [viewMode, setViewMode] = useExplorerViewMode(desktopPreferences, onDesktopPreferencesChange);
  const [showFolders, setShowFolders] = useState(() => desktopPreferences?.showFolderTree ?? true);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [selectedDrive, setSelectedDrive] = useState("");
  const [anchor, setAnchor] = useState("");
  const [localClipboard, setLocalClipboard] = useState(null);
  const clipboard = sharedClipboard === undefined ? localClipboard : sharedClipboard;
  const setClipboard = onClipboardChange || setLocalClipboard;
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filePreview, setFilePreview] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [connectionsOpen, setConnectionsOpen] = useState(Boolean(initialLocation?.openConnections));
  const [networkMode, setNetworkMode] = useState(null);
  const searchRef = useRef(null);
  const searchingActive = query.trim().length >= 2;
  const visible = searchingActive ? results : entries;
  const selectedEntries = visible.filter((entry) => selected.has(keyOf(entry)));
  const driveById = new Map(drives.map((drive) => [drive.id, drive]));
  const activeDrive = location ? driveById.get(location.driveId) : null;
  const pendingInvitations = invitations.filter((item) => String(item.status).toLowerCase() === "pending").length;
  const currentScope = (scope) => scopeRef.current === scope;
  const openMode = desktopPreferences?.openMode || "double";
  const pathSeparator = explorerPathSeparator(desktopPreferences);
  useEffect(() => {
    if (typeof desktopPreferences?.showFolderTree === "boolean") setShowFolders(desktopPreferences.showFolderTree);
  }, [desktopPreferences?.showFolderTree]);
  function toggleFolders() {
    const next = !showFolders;
    setShowFolders(next);
    onDesktopPreferencesChange?.({ ...desktopPreferences, showFolderTree: next });
  }

  function resetView(startLocation = null) {
    navigationRef.current = { entries: [startLocation], index: 0 };
    requestRef.current++; searchRequestRef.current++;
    setLocation(startLocation); setHistoryIndex(0); setDrives([]); setInvitations([]); setEntries([]); setTreeEntries({}); setExpandedDrives(new Set());
    setQuery(""); setResults([]); setSelected(new Set()); setSelectedDrive(""); setAnchor("");
    if (sharedClipboard === undefined) setLocalClipboard(null);
    setError(""); setNotice(""); setFilePreview(null); setDeleteConfirm(null); setConnectionsOpen(false); setNetworkMode(null);
  }

  async function refreshDrives(scope = scopeRef.current) {
    const [nextDrives, nextInvitations] = await Promise.all([adapter.listDrives(), adapter.listInvitations?.() || []]);
    if (!currentScope(scope)) return;
    setDrives(nextDrives); setInvitations(nextInvitations);
  }

  useEffect(() => {
    const scope = {}; scopeRef.current = scope;
    const initial = adapter === initialAdapterRef.current && viewerRevision === initialViewerRevisionRef.current ? initialLocation : null;
    const seed = initial?.driveId ? initial : null;
    resetView(seed); setBusy(true);
    setConnectionsOpen(Boolean(initial?.openConnections));
    Promise.all([adapter.listDrives(), adapter.getPreviewMembers?.() || [], adapter.getViewer?.() || "", adapter.listInvitations?.() || [],
      seed ? adapter.listEntries(seed.driveId, seed.folderId) : []])
      .then(([nextDrives, nextMembers, nextViewer, nextInvitations, nextEntries]) => {
        if (currentScope(scope)) {
          setDrives(nextDrives); setMembers(nextMembers); setViewer(nextViewer); setInvitations(nextInvitations); setEntries(nextEntries);
          if (seed) {
            const seedDrive = nextDrives.find((drive) => drive.id === seed.driveId);
            if ((seed.folderId ?? null) === (seedDrive?.rootId ?? null)) {
              setTreeEntries({ [seed.driveId]: nextEntries.filter((entry) => entry.type === "folder") });
              setExpandedDrives(new Set([seed.driveId]));
            }
          }
        }
      }).catch((failure) => { if (currentScope(scope)) setError(errorText(failure)); })
      .finally(() => { if (currentScope(scope)) setBusy(false); });
    return () => { scopeRef.current = null; requestRef.current++; searchRequestRef.current++; };
  }, [adapter, viewerRevision]);

  useEffect(() => {
    if (observedWorkspaceRevisionRef.current === workspaceRevision?.version) return;
    observedWorkspaceRevisionRef.current = workspaceRevision?.version;
    if (!workspaceRevision?.version || workspaceRevision.sourceId === windowId) return;
    const scope = scopeRef.current;
    void refreshVisible(scope).catch((failure) => { if (currentScope(scope)) setError(errorText(failure)); });
    void refreshDrives(scope).catch((failure) => { if (currentScope(scope)) setError(errorText(failure)); });
  }, [workspaceRevision]);

  useEffect(() => {
    setSelected(new Set()); setAnchor("");
    const request = ++searchRequestRef.current;
    const scope = scopeRef.current;
    if (!searchingActive) { setResults([]); setSearching(false); return; }
    setSearching(true);
    const timer = window.setTimeout(() => {
      Promise.resolve(adapter.search(query.trim())).then((items) => {
        if (currentScope(scope) && request === searchRequestRef.current) setResults(items);
      }).catch((failure) => { if (currentScope(scope) && request === searchRequestRef.current) setError(errorText(failure)); })
        .finally(() => { if (currentScope(scope) && request === searchRequestRef.current) setSearching(false); });
    }, 160);
    return () => window.clearTimeout(timer);
  }, [adapter, query, searchingActive, viewer]);

  async function navigate(next, historyIndexOverride) {
    if (busy) return;
    const scope = scopeRef.current, request = ++requestRef.current;
    setBusy(true); setError(""); setNotice("");
    try {
      const nextEntries = next ? await adapter.listEntries(next.driveId, next.folderId) : [];
      if (!currentScope(scope) || request !== requestRef.current) return;
      setLocation(next); setEntries(nextEntries); setQuery(""); setSelected(new Set()); setSelectedDrive(""); setAnchor(""); setFilePreview(null);
      if (next) {
        setExpandedDrives((current) => new Set([...current, next.driveId]));
        if (!next.folderId) setTreeEntries((current) => ({ ...current, [next.driveId]: nextEntries.filter((entry) => entry.type === "folder") }));
      }
      const history = navigationRef.current;
      if (Number.isInteger(historyIndexOverride)) history.index = historyIndexOverride;
      else if (locationKey(history.entries[history.index]) !== locationKey(next)) {
        history.entries = [...history.entries.slice(0, history.index + 1), next]; history.index++;
      }
      setHistoryIndex(history.index);
    } catch (failure) { if (currentScope(scope)) setError(errorText(failure)); }
    finally { if (currentScope(scope) && request === requestRef.current) setBusy(false); }
  }

  const openFolderLocation = (next) => {
    if (busy) return;
    return openExplorerFolder(next, desktopPreferences, onOpenNewWindow, navigate);
  };
  const driveLocation = (drive) => ({ driveId: drive.id, folderId: drive.rootId ?? null, trail: [] });
  const openDrive = (drive) => openFolderLocation(driveLocation(drive));
  async function openEntry(entry) {
    if (busy) return;
    if (entry.type === "folder") {
      const trail = location?.driveId === entry.driveId && !searchingActive ? location.trail : [];
      await openFolderLocation({ driveId: entry.driveId, folderId: entry.id, trail: [...trail, { id: entry.id, name: entry.name }] });
    } else {
      const scope = scopeRef.current; setBusy(true); setError("");
      try { const file = await adapter.openFile(entry.driveId, entry.id); if (currentScope(scope)) setFilePreview(file); }
      catch (failure) { if (currentScope(scope)) setError(errorText(failure)); }
      finally { if (currentScope(scope)) setBusy(false); }
    }
  }

  function previewTreeNodes(items, driveId, parentTrail = []) {
    return items.filter((item) => item.type === "folder").map((folder) => ({
      ...folder, driveId, treeTrail: [...parentTrail, { id: folder.id, name: folder.name }],
    }));
  }
  async function loadPreviewTreeChildren(folder, { signal } = {}) {
    const scope = scopeRef.current;
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    const items = await adapter.listEntries(folder.driveId, folder.id);
    if (!currentScope(scope) || signal?.aborted) throw signal?.reason || new DOMException("Abgebrochen", "AbortError");
    return previewTreeNodes(items, folder.driveId, folder.treeTrail);
  }

  async function toggleDrive(drive) {
    if (expandedDrives.has(drive.id)) { setExpandedDrives((current) => { const next = new Set(current); next.delete(drive.id); return next; }); return; }
    const scope = scopeRef.current;
    try {
      const items = await adapter.listEntries(drive.id, drive.rootId ?? null);
      if (currentScope(scope)) { setTreeEntries((current) => ({ ...current, [drive.id]: items.filter((item) => item.type === "folder") })); setExpandedDrives((current) => new Set([...current, drive.id])); }
    } catch (failure) { if (currentScope(scope)) setError(errorText(failure)); }
  }

  function choose(entry, event = {}) {
    const key = keyOf(entry);
    if (event.shiftKey && anchor) {
      const start = visible.findIndex((item) => keyOf(item) === anchor), end = visible.findIndex((item) => keyOf(item) === key);
      if (start >= 0 && end >= 0) { const next = event.ctrlKey || event.metaKey ? new Set(selected) : new Set(); visible.slice(Math.min(start, end), Math.max(start, end) + 1).forEach((item) => next.add(keyOf(item))); setSelected(next); return; }
    }
    if (event.ctrlKey || event.metaKey || event.checkbox) setSelected((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; });
    else setSelected(new Set([key]));
    setAnchor(key);
  }

  const canCopy = !busy && selectedEntries.length > 0 && selectedEntries.every((entry) => driveById.get(entry.driveId)?.capabilities?.read !== false);
  const canRemove = !busy && selectedEntries.length > 0 && selectedEntries.every((entry) => driveById.get(entry.driveId)?.capabilities?.delete !== false);
  const canPaste = !busy && !searchingActive && location && activeDrive?.capabilities?.write !== false && clipboard?.entries.length > 0;
  function copySelection(mode) {
    setClipboard({ mode, entries: selectedEntries.map(({ driveId, id }) => ({ driveId, id })) });
    setNotice(`${selectedEntries.length} ${selectedEntries.length === 1 ? "Element" : "Elemente"} zum ${mode === "cut" ? "Ausschneiden" : "Kopieren"} markiert.`);
  }

  async function refreshVisible(scope) {
    const request = requestRef.current, searchRequest = searchRequestRef.current;
    const active = () => currentScope(scope) && request === requestRef.current
      && (!searchingActive || searchRequest === searchRequestRef.current);
    const next = searchingActive ? await adapter.search(query.trim()) : location ? await adapter.listEntries(location.driveId, location.folderId) : [];
    if (!active()) return;
    if (searchingActive) setResults(next); else setEntries(next);
    const roots = await Promise.all([...expandedDrives].map(async (driveId) => [driveId, (await adapter.listEntries(driveId, null)).filter((item) => item.type === "folder")]));
    if (active()) setTreeEntries((current) => ({ ...current, ...Object.fromEntries(roots) }));
  }

  async function paste() {
    if (!canPaste) return;
    const scope = scopeRef.current, value = clipboard;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await adapter.transfer({ entries: value.entries, targetDriveId: location.driveId, targetFolderId: location.folderId, mode: value.mode });
      if (!currentScope(scope)) return;
      if (value.mode === "cut") setClipboard(null);
      setSelected(new Set()); setNotice(result?.cloudTransfers?.length
        ? "Vorschau: Cloud-Übertragung simuliert. Der Bonni-Dateiinhalt bleibt einmal gespeichert."
        : value.mode === "cut" ? "Verweise wurden verschoben." : "Verweise wurden kopiert.");
      onWorkspaceChange?.();
      await refreshVisible(scope);
    } catch (failure) { if (currentScope(scope)) setError(errorText(failure)); }
    finally { if (currentScope(scope)) setBusy(false); }
  }

  async function confirmDelete() {
    if (!deleteConfirm || busy) return;
    const scope = scopeRef.current, value = deleteConfirm;
    setBusy(true); setError(""); setNotice("");
    try {
      await adapter.deleteEntries(value.map(({ driveId, id }) => ({ driveId, id })));
      if (!currentScope(scope)) return;
      setDeleteConfirm(null); setSelected(new Set()); setNotice("Verzeichniseinträge wurden entfernt.");
      onWorkspaceChange?.();
      await refreshVisible(scope);
    } catch (failure) { if (currentScope(scope)) { setDeleteConfirm(null); setError(errorText(failure)); } }
    finally { if (currentScope(scope)) setBusy(false); }
  }

  async function switchViewer(email) {
    if (busy || email === viewer) return;
    const scope = {}; scopeRef.current = scope; resetView(); setBusy(true);
    try {
      await adapter.setViewer(email);
      if (!currentScope(scope)) return;
      if (onViewerChange) { onViewerChange(email); return; }
      setViewer(email);
      const [nextViewer, nextDrives, nextInvitations] = await Promise.all([adapter.getViewer(), adapter.listDrives(), adapter.listInvitations?.() || []]);
      if (currentScope(scope)) { setViewer(nextViewer); setDrives(nextDrives); setInvitations(nextInvitations); }
    } catch (failure) { if (currentScope(scope)) setError(errorText(failure)); }
    finally { if (currentScope(scope)) setBusy(false); }
  }

  const menus = [
    { id: "file", label: "Datei", items: [
      { id: "new-window", label: "Neues Fenster", disabled: busy || !onOpenNewWindow, onSelect: () => onOpenNewWindow(location) },
      { id: "open", label: "Öffnen", disabled: busy || selectedEntries.length !== 1, onSelect: () => openEntry(selectedEntries[0]) },
      { id: "computer", label: "Arbeitsplatz", disabled: busy, onSelect: () => navigate(null) },
    ] },
    { id: "edit", label: "Bearbeiten", items: [
      { id: "copy", label: "Kopieren", disabled: !canCopy, onSelect: () => copySelection("copy") },
      { id: "cut", label: "Ausschneiden", disabled: !canCopy || !canRemove, onSelect: () => copySelection("cut") },
      { id: "paste", label: "Einfügen", disabled: !canPaste, onSelect: paste },
      { id: "select-all", label: "Alles auswählen", disabled: busy || !visible.length, onSelect: () => setSelected(new Set(visible.map(keyOf))) },
      { id: "clear", label: "Auswahl aufheben", disabled: !selected.size, onSelect: () => setSelected(new Set()) },
      { id: "delete", label: "Löschen", disabled: !canRemove, onSelect: () => setDeleteConfirm([...selectedEntries]) },
    ] },
    { id: "view", label: "Ansicht", items: explorerViewMenuItems(viewMode, setViewMode) },
    { id: "extras", label: "Extras", items: [
      { id: "folder-options", label: "Ordneroptionen …", disabled: !onOpenFolderOptions, onSelect: onOpenFolderOptions },
      { id: "connect", label: "Verbinden", onSelect: () => setConnectionsOpen(true) },
      { id: "network-create", label: "Netzwerkfestplatte erstellen", disabled: busy || !adapter.createNetworkDrive, onSelect: () => setNetworkMode("create") },
      { id: "invitations", label: `Einladungen${pendingInvitations ? ` (${pendingInvitations})` : ""}`, disabled: busy || !adapter.listInvitations, onSelect: () => setNetworkMode("invitations") },
    ] },
  ];

  const showingDrives = !location && !searchingActive;
  const driveTile = (drive) => <div className={`member-storage-preview-entry${selectedDrive === drive.id ? " is-selected" : ""}`} role={viewMode === "tiles" ? "listitem" : undefined} key={drive.id} data-preview-drive={drive.id}><button type="button" className="member-storage-preview-tile member-storage-preview-drive" aria-label={`${drive.name} öffnen`} aria-pressed={selectedDrive === drive.id}
              onClick={(event) => { setSelectedDrive(drive.id); if (activatesExplorerEntry(event, openMode)) openDrive(drive); }}
              onDoubleClick={(event) => { if (activatesExplorerEntry(event, openMode, "double")) openDrive(drive); }}><StorageIcon drive={drive} /><strong className="member-storage-preview-name">{drive.name}</strong><small className="member-storage-preview-meta">{["local", "member-local"].includes(drive.id) || ["local", "disk"].includes(drive.provider) ? "Dateiablage" : "Beispielverbindung"}</small></button></div>;
  const entryTile = (entry) => <div role={viewMode === "tiles" ? "listitem" : undefined} key={keyOf(entry)} data-preview-entry={entry.id} data-entry-id={entry.id} data-object-id={entry.objectId} data-preview-drive-id={entry.driveId} className={`member-storage-preview-entry${selected.has(keyOf(entry)) ? " is-selected" : ""}${clipboard?.mode === "cut" && clipboard.entries.some((item) => item.driveId === entry.driveId && item.id === entry.id) ? " is-cut" : ""}`}>
                <input type="checkbox" className="member-storage-preview-check" aria-label={`${entry.name} auswählen`} checked={selected.has(keyOf(entry))} onChange={() => choose(entry, { checkbox: true })} />
                <button type="button" className="member-storage-preview-tile" aria-label={`${entry.name} markieren`} aria-pressed={selected.has(keyOf(entry))} title={`${openMode === "single" ? "Einfachklick" : "Doppelklick"} oder Eingabetaste zum Öffnen`}
                  onClick={(event) => { choose(entry, event); if (activatesExplorerEntry(event, openMode)) openEntry(entry); }}
                  onDoubleClick={(event) => { if (activatesExplorerEntry(event, openMode, "double")) openEntry(entry); }}
                  onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(entry); openEntry(entry); } }}><StorageIcon type={entry.type} name={entry.name} mimeType={entry.mimeType} originalName={entry.originalName} /><strong className="member-storage-preview-name">{entry.name}</strong><small className="member-storage-preview-meta">{entry.type === "folder" ? "Ordner" : bytes(entry.sizeBytes, desktopPreferences?.locale)}</small></button>
              </div>;
  const viewItems = showingDrives ? drives.map((drive) => ({
    id: drive.id, title: drive.name, typeLabel: "Laufwerk", sizeLabel: "—",
    modifiedLabel: explorerModified(drive.modifiedAt || drive.updatedAt, desktopPreferences?.locale), content: driveTile(drive),
  })) : visible.map((entry) => ({
    id: keyOf(entry), title: entry.name, typeLabel: entry.type === "folder" ? "Ordner" : explorerFileType(entry.name),
    sizeLabel: entry.type === "folder" ? "—" : explorerSize(entry.sizeBytes, desktopPreferences?.locale),
    modifiedLabel: explorerModified(entry.modifiedAt || entry.updatedAt, desktopPreferences?.locale), content: entryTile(entry),
  }));

  return <section className={`member-page-frame member-file-storage member-storage-preview${desktopPreferences?.iconSize === "small" ? " has-small-icons" : ""}`} aria-label="Arbeitsplatz Dateiverwaltung">
    <div className="member-file-storage-menu-row">
      <ExplorerMenubar menus={menus} resetKey={`${viewer}:${locationKey(location)}`} />
      <label className="member-file-storage-search"><span aria-hidden="true">⌕</span><input ref={searchRef} type="search" placeholder="Suche" aria-label="Dateiablage durchsuchen" disabled={busy} value={query} onChange={(event) => setQuery(event.target.value)} />{query && <button type="button" aria-label="Suche leeren" onClick={() => setQuery("")}>×</button>}</label>
    </div>
    <div className="member-file-storage-toolbar">
      <button type="button" className="member-file-storage-tool" aria-label="Zurück" disabled={busy || (!query && historyIndex === 0)} onClick={() => query ? setQuery("") : navigate(navigationRef.current.entries[historyIndex - 1], historyIndex - 1)}><span aria-hidden="true">←</span><span className="member-file-storage-tool__label">Zurück</span></button>
      <button type="button" className="member-file-storage-tool" aria-label="Vor" disabled={busy || Boolean(query) || historyIndex >= navigationRef.current.entries.length - 1} onClick={() => navigate(navigationRef.current.entries[historyIndex + 1], historyIndex + 1)}><span aria-hidden="true">→</span><span className="member-file-storage-tool__label">Vor</span></button>
      <span className="member-file-storage-address-label">Adresse</span>
      <nav className="member-file-storage-breadcrumb" aria-label="Dateipfad"><button type="button" onClick={() => navigate(null)}>Arbeitsplatz</button>
        {location && <><span aria-hidden="true">{pathSeparator}</span><button type="button" onClick={() => activeDrive && navigate(driveLocation(activeDrive))}>{activeDrive?.name}</button>{location.trail.map((folder, index) => <span className="member-file-storage-breadcrumb__part" key={folder.id}><span aria-hidden="true">{pathSeparator}</span><button type="button" onClick={() => navigate({ driveId: location.driveId, folderId: folder.id, trail: location.trail.slice(0, index + 1) })}>{folder.name}</button></span>)}</>}
      </nav>
    </div>
    <div className={`member-file-storage-workspace${showFolders ? " has-folder-tree" : ""}`}>
      {showFolders && <nav className="member-file-storage-tree" aria-label="Ordner"><h3 className="member-file-storage-tree__title">Ordner</h3>
        <button type="button" aria-label="Dokumentenablage anzeigen" onClick={onOpenDocumentArchive} disabled={!onOpenDocumentArchive || busy}>
          <ProtectedFolderIcon locked /><span>Dokumentenablage</span>
        </button>
        <div className="member-file-storage-tree-row"><button type="button" className="member-file-storage-tree-toggle" aria-label={computerExpanded ? "Arbeitsplatz reduzieren" : "Arbeitsplatz erweitern"} aria-expanded={computerExpanded} onClick={() => setComputerExpanded((current) => !current)}>{computerExpanded ? "−" : "+"}</button><button type="button" aria-label="Arbeitsplatz anzeigen" onClick={() => navigate(null)}>Arbeitsplatz</button></div>
        {computerExpanded && <div className="member-file-storage-tree-group">{drives.map((drive) => <div key={drive.id}>
          <div className="member-file-storage-tree-row"><button type="button" className="member-file-storage-tree-toggle" aria-label={`${drive.name} ${expandedDrives.has(drive.id) ? "reduzieren" : "erweitern"}`} aria-expanded={expandedDrives.has(drive.id)} onClick={() => toggleDrive(drive)}>{expandedDrives.has(drive.id) ? "−" : "+"}</button><button type="button" aria-label={`${drive.name} anzeigen`} disabled={busy} onClick={() => openDrive(drive)}><StorageIcon drive={drive} /><span>{drive.name}</span></button></div>
          {expandedDrives.has(drive.id) && <div className="member-file-storage-tree-group">
            <CompactFolderTree nodes={previewTreeNodes(treeEntries[drive.id] || [], drive.id)}
              getKey={keyOf} scopeKey={`${viewer}:${drive.id}`} selectedKey={location?.driveId === drive.id && location.folderId ? `${drive.id}:${location.folderId}` : undefined}
              loadChildren={loadPreviewTreeChildren}
              onOpen={(folder) => openFolderLocation({ driveId: folder.driveId, folderId: folder.id, trail: folder.treeTrail })} />
          </div>}
        </div>)}</div>}
        <FolderTreeTrashButton onOpenTrash={onOpenTrash} />
      </nav>}
      <div className="member-page-frame__content member-file-storage__content">
        <div className="member-storage-preview-context">
          {members.length > 0 && <label>Beispielkonto <select aria-label="Beispielkonto" value={viewer} disabled={busy} onChange={(event) => switchViewer(event.target.value)}>{members.map((member) => <option key={member.email} value={member.email}>{member.email}</option>)}</select></label>}
          <span>{selectedEntries.length ? `${selectedEntries.length} ausgewählt` : searchingActive ? "Suchergebnisse" : location ? activeDrive?.name : `${drives.length} Laufwerke`}</span>
        </div>
        {error && <div className="member-file-storage-message is-error" role="alert">{error}</div>}
        {notice && <div className="member-file-storage-message is-success" role="status">{notice}</div>}
        {busy || searching ? <div className="member-file-storage-state"><span className="member-file-storage-spinner" /><strong>{searching ? "Dateien werden gesucht …" : "Dateiverwaltung wird geladen …"}</strong></div>
          : <ExplorerItemsView viewMode={viewMode} items={viewItems}
              ariaLabel={showingDrives ? "Laufwerke" : "Dateien und Ordner"}
              tilesContent={<div className="member-storage-preview-grid" role="list" aria-label={showingDrives ? "Laufwerke" : "Dateien und Ordner"}>{viewItems.map((item) => item.content)}</div>} />}
        {!busy && !searching && (location || searchingActive) && visible.length === 0 && <p className="member-storage-preview-empty">{searchingActive ? "Keine passenden Dateien gefunden." : "Dieser Ordner ist leer."}</p>}
      </div>
    </div>
    <footer className="member-storage-preview-footer"><span>{clipboard ? `${clipboard.entries.length} ${clipboard.mode === "cut" ? "zum Ausschneiden" : "zum Kopieren"} markiert` : `${selectedEntries.length} ausgewählt`}</span><span className="member-storage-preview-note">Virtuelle Laufwerke · Beispieldaten · Keine echte Verbindung</span></footer>
    {connectionsOpen && <MemberConnectionsDialog onClose={() => setConnectionsOpen(false)} />}
    {networkMode && <MemberNetworkDriveDialog adapter={adapter} mode={networkMode} onClose={() => setNetworkMode(null)} onChanged={async () => { await refreshDrives(); onWorkspaceChange?.(); }} />}
    {filePreview && <PreviewDialog title={filePreview.name || filePreview.entry?.name || "Beispieldatei"} onClose={() => setFilePreview(null)}><p className="member-storage-preview-note">Beispieldatei · Keine echte Cloud-Verbindung</p><pre className="member-storage-preview-text">{filePreview.text ?? "Für diese Beispieldatei ist keine Textvorschau vorhanden."}</pre></PreviewDialog>}
    {deleteConfirm && <PreviewDialog title="Verzeichniseinträge entfernen" onClose={() => { if (!busy) setDeleteConfirm(null); }} actions={<><button type="button" disabled={busy} onClick={() => setDeleteConfirm(null)}>Abbrechen</button><button type="button" disabled={busy} onClick={confirmDelete}>Einträge entfernen</button></>}><p>{deleteConfirm.length === 1 ? `„${deleteConfirm[0].name}“` : `${deleteConfirm.length} ausgewählte Einträge`}: Aus diesem Verzeichnis entfernen?</p><p>Der Dateiinhalt bleibt zentral gespeichert. Der Papierkorb ist noch nicht angebunden.</p></PreviewDialog>}
  </section>;
}
