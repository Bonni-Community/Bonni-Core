import { useCallback, useEffect, useRef, useState } from "react";

import ExplorerItemsView from "./ExplorerItemsView.jsx";
import { useExplorerViewMode, explorerViewMenuItems, explorerFileType, explorerSize, explorerModified } from "./useExplorerViewMode.js";
import ExplorerMenubar from "./ExplorerMenubar.jsx";
import MemberConnectionsDialog, { ProviderIcon } from "./MemberConnectionsDialog.jsx";
import FolderTreeTrashButton from "./FolderTreeTrashButton.jsx";
import CompactFolderTree from "./CompactFolderTree.jsx";
import ProtectedFolderIcon from "./ProtectedFolderIcon.jsx";
import FileTypeIcon from "./FileTypeIcon.jsx";
import { validArchiveBusiness } from "../../api/documentArchiveApi.js";
import ArchivePhotoChoice from "./ArchivePhotoChoice.jsx";
import { canConvertPhoto } from "../../recognition/photoPdf.js";
import { loadPhotoPdf } from "../../recognition/loadPhotoPdf.js";
import { RecognitionProgress } from "./ArchiveRecognition.jsx";
import { archiveAccess, archiveKinds } from "./DocumentBusinessDialog.jsx";
import ArchiveContextMenu from "./ArchiveContextMenu.jsx";
import { activatesExplorerEntry, explorerPathSeparator } from "./explorerPreferences.js";
import { useMemberDesktop } from "../desktop/MemberDesktopContext.jsx";
import { isSupportedArchive } from "../../api/archiveToolsApi.js";
import "../shared/MemberPageFrame.css";
import "./MemberFileStorageView.css";

function folderTypeLabel(folder) {
  if (folder?.kind === "MY_DOCUMENTS") return "Persönliche Dateiablage";
  if (folder?.kind === "PERSONAL") return "Persönlicher Ordner";
  if (folder?.kind === "DOCUMENTS") return "Bereitgestellte Dokumente";
  if (folder?.kind === "APP") return "App-Ordner";
  return folder?.shared ? "Freigegebener Ordner" : "Ordner";
}

function accessLabel(folder) {
  if (!folder?.readOnly && !folder?.permissions?.write && folder?.permissions?.deposit) return "Dateien abgeben";
  if (folder?.readOnly || !folder?.permissions?.write) return "Nur lesen";
  return "Lesen & Schreiben";
}

function folderIcon(folder) {
  if (folder?.virtualDocuments || folder?.protected || folder?.kind === "PERSONAL") return <ProtectedFolderIcon locked />;
  if (folder?.kind === "DOCUMENTS") return <ProtectedFolderIcon locked />;
  if (folder?.shared) return "🤝";
  return <ProtectedFolderIcon />;
}

function fileIcon(file) {
  return <FileTypeIcon name={file?.displayName || file?.name} originalName={file?.originalName || file?.name} mimeType={file?.mimeType || file?.type} />;
}

function formatBytes(value, locale = "de-DE") {
  const bytes = Number(value || 0);
  const number = (amount, fractionDigits = 0) => amount.toLocaleString(locale === "en-GB" ? "en-GB" : "de-DE", { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits });
  if (bytes < 1024) return `${number(bytes)} B`;
  if (bytes < 1024 * 1024) return `${number(bytes / 1024, 1)} KB`;
  return `${number(bytes / 1024 / 1024, 1)} MB`;
}

function initialDisplayName(file) {
  const name = String(file?.name || "Datei");
  const lastDot = name.lastIndexOf(".");
  return lastDot > 0 ? name.slice(0, lastDot) : name;
}

// Only the explicitly selected file crosses the queue and upload boundaries.
function uploadPayload(entry) {
  if (!entry.photo) return entry;
  const {photo, ...payload} = entry;
  return payload;
}

function useEntryContext(onContext) {
  const pressRef = useRef(null);
  const suppressClick = useRef(false);
  useEffect(() => () => window.clearTimeout(pressRef.current?.timer), []);
  const clear = () => { window.clearTimeout(pressRef.current?.timer); pressRef.current = null; };
  return {
    onContextMenu(event) { event.preventDefault(); clear(); onContext?.(event.clientX, event.clientY, event.currentTarget); },
    onPointerDown(event) {
      if (event.pointerType !== "touch" && event.pointerType !== "pen") return;
      clear();
      const x = event.clientX, y = event.clientY, trigger = event.currentTarget;
      pressRef.current = { x, y, timer: window.setTimeout(() => { suppressClick.current = true; onContext?.(x, y, trigger); }, 550) };
    },
    onPointerMove(event) {
      const press = pressRef.current;
      if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) clear();
    },
    onPointerUp: clear, onPointerCancel: clear,
    allowClick() { if (suppressClick.current) { suppressClick.current = false; return false; } return true; },
  };
}

function FolderCard({ folder, onOpen, onContext, openMode, selected, onSelect }) {
  const { allowClick, ...events } = useEntryContext((x, y, trigger) => onContext?.(folder, x, y, trigger));
  return <button type="button" className={`member-desktop-icon${selected ? " is-selected" : ""}`} {...events}
    onClick={(event) => { if (allowClick()) { onSelect?.(folder); if (activatesExplorerEntry(event, openMode)) onOpen?.(folder); } }}
    onDoubleClick={(event) => { if (activatesExplorerEntry(event, openMode, "double")) onOpen?.(folder); }}
    aria-pressed={Boolean(selected)}
    title={`${folderTypeLabel(folder)} · ${accessLabel(folder)}`}
    aria-label={`${folder?.name || "Ordner"} öffnen`}>
    <span className="member-desktop-icon__art" aria-hidden="true">{folderIcon(folder)}</span>
    <strong>{folder?.name || "Ordner"}</strong>
    <small>{folder?.virtualDocuments ? "Persönlich · geschützt" : `${folder?.shared ? "Geteilt · " : ""}${accessLabel(folder)}`}</small>
  </button>;
}

function FileCard({ file, busy = false, selected = false, openMode, locale, onSelect, onDownload, onOpenArchive, onInspect, onContext, onPrepareDrag, onDragNotice, ownerKey, submissionState }) {
  const name = file?.displayName || "Datei";
  const opensArchive = Boolean(onOpenArchive && isSupportedArchive(file));
  const open = opensArchive ? onOpenArchive : onDownload;
  const prepared = useRef(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const canNativeDrag = /(?:Chrome|Chromium|Edg)\//.test(globalThis.navigator?.userAgent || "") && !/Android/.test(globalThis.navigator?.userAgent || "");
  async function prepare() {
    const result = await onPrepareDrag?.(file);
    if (mounted.current) prepared.current = result;
    return result;
  }
  const { allowClick, ...events } = useEntryContext((x, y, trigger) => { onSelect?.(file, trigger); onContext?.(file, x, y, trigger); });
  return <>
    <button type="button" className={`member-desktop-icon${selected ? " is-selected" : ""}`} {...events}
      onPointerEnter={() => { if (canNativeDrag && Number(file.sizeBytes || 0) <= 10 * 1024 * 1024) void prepare(); }}
      onFocus={(event) => onSelect?.(file, event.currentTarget)}
      onClick={(event) => { if (allowClick()) { onSelect?.(file, event.currentTarget); if (activatesExplorerEntry(event, openMode)) open?.(file); } }}
      onDoubleClick={(event) => { if (activatesExplorerEntry(event, openMode, "double")) open?.(file); }}
      draggable={!busy}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData("application/x-bonni-archive-file", JSON.stringify({ fileId: file.id, ownerKey, file: { id: file.id, displayName: file.displayName, originalName: file.originalName, mimeType: file.mimeType, sizeBytes: file.sizeBytes } }));
        if (canNativeDrag && prepared.current?.url) {
          const item = prepared.current;
          event.dataTransfer.setData("DownloadURL", `${item.mimeType}:${String(item.name).replace(/[:\r\n]/g, "_")}:${item.url}`);
        } else {
          onDragNotice?.(canNativeDrag ? "Download wird vorbereitet. Ziehe die Datei danach erneut heraus oder nutze „Herunterladen“." : "Zum Speichern auf diesem Gerät bitte im Rechtsklick-Menü „Herunterladen“ wählen.");
          if (canNativeDrag) void prepare();
        }
      }}
      disabled={busy} aria-label={`${name} ${opensArchive ? "öffnen" : "herunterladen"}`} aria-pressed={selected}
      title={`${name} · ${file?.originalName || "Datei"} · ${formatBytes(file?.sizeBytes, locale)}`}>
      <span className="member-desktop-icon__art" aria-hidden="true">{fileIcon(file)}</span>
      <strong>{name}</strong><small>{busy ? "Bitte warten …" : formatBytes(file?.sizeBytes, locale)}</small>
      {submissionState && <small className="member-file-storage-submission-badge">{submissionState.target === "stueberl" ? "StüberlApp" : "KontorApp"} · {submissionState.statusLabel || submissionState.status}</small>}
    </button>
    <button type="button" className="member-desktop-item__details" aria-label={`${name}: Details und Aktionen`}
      onClick={(event) => onInspect?.(file, event.currentTarget)}><span aria-hidden="true">•••</span></button>
  </>;
}

function ArchiveDrive({ onOpen, openMode, selected, onSelect }) {
  return <button type="button" className={`member-desktop-icon${selected ? " is-selected" : ""}`}
    onClick={(event) => { onSelect?.(); if (activatesExplorerEntry(event, openMode)) onOpen?.(); }}
    onDoubleClick={(event) => { if (activatesExplorerEntry(event, openMode, "double")) onOpen?.(); }}
    aria-pressed={Boolean(selected)} aria-label="Festplatte öffnen">
    <span className="member-desktop-icon__art" aria-hidden="true">
      <svg className="member-desktop-drive-icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="5" y="9" width="38" height="30" rx="4" />
        <path d="M5 29h38M12 34h15" /><circle cx="36" cy="34" r="1" />
      </svg>
    </span>
    <strong>Festplatte</strong>
    <small>Dateiablage</small>
  </button>;
}

function FileDetails({ file, busy = false, initiallyEditing = false, locale, onDownload, onOpenArchive, onEditBusiness, onRename, onClose }) {
  const closeRef = useRef(null);
  const [editing, setEditing] = useState(Boolean(initiallyEditing && file?.canRename && onRename));
  const [displayName, setDisplayName] = useState(file?.displayName || "");

  useEffect(() => {
    setDisplayName(file?.displayName || "");
  }, [file?.displayName, file?.id]);

  useEffect(() => {
    if (!initiallyEditing) closeRef.current?.focus();
  }, [file?.id]);

  async function submitRename(event) {
    event.preventDefault();
    if (!displayName.trim() || busy) return;
    const changed = await onRename?.(file, displayName.trim());
    if (changed) setEditing(false);
  }

  return (
    <aside className="member-file-storage-details" aria-label={`Details zu ${file?.displayName || "Datei"}`}>
      <div className="member-file-storage-details__heading">
        <strong><span aria-hidden="true">{fileIcon(file)}</span> {file?.displayName || "Datei"}</strong>
        <button type="button" ref={closeRef} onClick={onClose} aria-label="Dateidetails schließen">×</button>
      </div>
      <div className="member-file-storage-details__content">
        {editing ? (
          <form className="member-file-storage-file__rename" onSubmit={submitRename}>
            <label htmlFor={`archive-display-name-${file.id}`}>Anzeigename</label>
            <div>
              <input
                id={`archive-display-name-${file.id}`}
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                maxLength={180}
                autoFocus
              />
              <button type="submit" disabled={!displayName.trim() || busy}>Speichern</button>
              <button type="button" onClick={() => setEditing(false)} disabled={busy}>Abbrechen</button>
            </div>
          </form>
        ) : (
          <>
            <p>Speichername: {file?.storageName || "automatisch"}</p>
            <p>Original: {file?.originalName || "—"} · {formatBytes(file?.sizeBytes, locale)}</p>
          </>
        )}
      </div>

      {!editing ? (
        <span className="member-file-storage-file__actions">
          {onEditBusiness && validArchiveBusiness(file.business) &&
            <button type="button" onClick={() => onEditBusiness(file)} disabled={busy}>Dokumentart und Freigabe</button>}
          {onOpenArchive && isSupportedArchive(file) && <button type="button" onClick={() => onOpenArchive(file)} disabled={busy}>Mit 7-Zip öffnen</button>}
          {file?.canRename && onRename ? (
            <button type="button" onClick={() => setEditing(true)} disabled={busy}>
              Anzeigename ändern
            </button>
          ) : null}
          <button type="button" className="is-primary" onClick={() => onDownload?.(file)} disabled={busy}>
            {busy ? "Bitte warten …" : "Herunterladen"}
          </button>
        </span>
      ) : null}
    </aside>
  );
}

export default function MemberFileStorageView({
  token,
  windowed = false,
  computerLevel = false,
  documentsLevel = false,
  documentArchiveLevel = false,
  documentArchiveCanUpload = false,
  documentArchiveUploadQueue = null,
  documentArchiveEntries = [],
  documentArchiveTreeLoading = false,
  uploadProgress = null,
  entries = [],
  files = [],
  sharedEntries = [],
  sharedEntriesLoaded = true,
  rootEntries = entries,
  ownerKey,
  currentFolder,
  trail = [],
  loading = false,
  treeLoading = false,
  saving = false,
  busyFileId = "",
  searchQuery = "",
  searching = false,
  searchResults,
  error = "",
  notice = "",
  onOpenFolder,
  onOpenSearchFolder,
  onOpenRoot,
  onOpenDocuments,
  onOpenDrive,
  onOpenComputer,
  onOpenDocumentArchive,
  onLoadDocumentArchiveTree,
  onLoadDriveTree,
  onLoadTreeChildren,
  onOpenNewWindow,
  onOpenTrash,
  desktopPreferences,
  onDesktopPreferencesChange,
  onOpenFolderOptions,
  initialConnectionsOpen = false,
  networkDrives = [],
  networkDrivesLoading = false,
  networkDrivesError = "",
  onOpenNetworkDrive,
  onNetworkConnectionsChanged,
  nextcloudDrives = [],
  nextcloudDrivesLoading = false,
  nextcloudDrivesError = "",
  onOpenNextcloudDrive,
  onNextcloudConnectionsChanged,
  transferDrives = [],
  transferDrivesLoading = false,
  transferDrivesError = "",
  onOpenTransferDrive,
  onTransferConnectionsChanged,
  webdavDrives = [],
  webdavDrivesLoading = false,
  webdavDrivesError = "",
  onOpenWebdavDrive,
  onWebdavConnectionsChanged,
  cloudDrives = [], cloudDrivesLoading = false, cloudDrivesError = "", onOpenCloudDrive, onCloudConnectionsChanged,
  localDrives = [], localDrivesLoading = false, localDrivesError = "", onOpenLocalDrive, onLocalConnectionsChanged,
  onImportLocalFolder, initialUploadOpen = false,
  usbDrives = [], usbDrivesLoading = false, usbDrivesError = "", onOpenUsbDrive, onUsbConnectionsChanged,
  onOpenTrail,
  onBack,
  onForward,
  canGoBack,
  canGoForward = false,
  onCreateFolder,
  onUploadFiles,
  onDownloadFile,
  onOpenArchive,
  onEditBusiness,
  newDocument,
  archiveToolsRequested = false,
  onCopyFile,
  onPasteReference,
  canPasteReference = false,
  onPrepareFileDrag,
  onSubmitDocument,
  documentTargets = [],
  submissionStates = {},
  initialSubmission = null,
  onRenameFile,
  onSearchQueryChange,
}) {
  const desktop = useMemberDesktop();
  const [viewMode, setViewMode] = useExplorerViewMode(desktopPreferences, onDesktopPreferencesChange);
  const fileInputRef = useRef(null);
  const cameraRef = useRef(null);
  const searchInputRef = useRef(null);
  const startRef = useRef(null);
  const startPanelRef = useRef(null);
  const contentRef = useRef(null);
  const inspectedTriggerRef = useRef(null);
  const detailRequestRef = useRef(0);
  const selectedFileTriggerRef = useRef(null);
  const [startOpen, setStartOpen] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(initialConnectionsOpen);
  const [showFolders, setShowFolders] = useState(() => desktopPreferences?.showFolderTree ?? (windowed || Boolean(window.matchMedia?.("(min-width: 760px)").matches)));
  const [computerExpanded, setComputerExpanded] = useState(true);
  const [driveExpanded, setDriveExpanded] = useState(() => !computerLevel && !documentArchiveLevel);
  const [documentArchiveExpanded, setDocumentArchiveExpanded] = useState(documentArchiveLevel);
  const [persistentLayout, setPersistentLayout] = useState(false);
  const [inspectedFile, setInspectedFile] = useState(null);
  const [selectedFileId, setSelectedFileId] = useState(null);
  const [selectedFolderId, setSelectedFolderId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [folderName, setFolderName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pendingUploads, setPendingUploads] = useState([]);
  const pendingUploadsRef = useRef([]);
  const queueWritesRef = useRef(Promise.resolve());
  const preparingUploadRef = useRef(false);
  const [preparingUpload, setPreparingUpload] = useState(false);
  const [restoringUploads, setRestoringUploads] = useState(false);
  const [persistingUploads, setPersistingUploads] = useState(false);
  const [restoredUploads, setRestoredUploads] = useState(false);
  const [uploadQueueWarning, setUploadQueueWarning] = useState("");
  const uploadContextKey = JSON.stringify([token, ownerKey, currentFolder?.id || "", computerLevel, documentsLevel, documentArchiveLevel]);
  const uploadContextRef = useRef(null);
  if (uploadContextRef.current?.key !== uploadContextKey) uploadContextRef.current = { key: uploadContextKey, active: true };
  const uploadContext = uploadContextRef.current;
  const archiveIntake = documentArchiveLevel && !currentFolder && !computerLevel && !documentsLevel;
  const uploadBusy = saving || preparingUpload;
  const queueWarning = "Auf diesem Gerät kann Bonni die Dateiauswahl gerade nicht für später speichern. Lass diese Seite bis zum Ende des Uploads geöffnet.";
  const replacePendingUploads = value => {
    const next = typeof value === "function" ? value(pendingUploadsRef.current) : value;
    pendingUploadsRef.current = next;
    setPendingUploads(next);
  };
  function writeUploadQueue(action) {
    if (!archiveIntake || !documentArchiveUploadQueue) return Promise.resolve();
    const context = uploadContext;
    const current = () => context.active && uploadContextRef.current === context;
    setPersistingUploads(true);
    const next = queueWritesRef.current.catch(() => undefined).then(async () => {
      // Finish mutations already requested by this account when a window closes.
      // Logout invalidates the queue instance before any later write can commit.
      try { await action(documentArchiveUploadQueue); }
      catch { if (current()) setUploadQueueWarning(queueWarning); }
    }).finally(() => { if (current() && queueWritesRef.current === next) setPersistingUploads(false); });
    queueWritesRef.current = next;
    return next;
  }
  useEffect(() => {
    uploadContext.active = true;
    return () => { uploadContext.active = false; };
  }, [uploadContext]);
  const [context, setContext] = useState(null);
  const [dragNotice, setDragNotice] = useState("");
  const [submission, setSubmission] = useState(null);
  const [submissionPayload, setSubmissionPayload] = useState({ issuer: "", receiptDate: "", amount: "", receiptNo: "", note: "" });
  const closeContext = useCallback(() => setContext(null), []);
  const myDocuments = rootEntries.find((folder) => folder.virtualDocuments);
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
  const selectFolder = (folder) => { setSelectedFolderId(folder?.id || "drive:archive"); setSelectedFileId(null); };
  function folderContext(folder, x, y, trigger, absolute = false) { setContext({ kind: "folder", entry: folder, x, y, trigger, absolute }); }
  function fileContext(file, x, y, trigger) { setContext({ kind: "file", entry: file, x, y, trigger }); }
  function createShortcut(folder, absolute = false) {
    if (documentArchiveLevel || typeof folder?.documentArchivePath === "string") return;
    desktop?.createShortcut?.({ title: folder.name, target: folder.virtualDocuments
      ? { kind: "documents" } : { kind: "folder", folder, trail: absolute ? [folder] : [...(documentsLevel ? [currentFolder] : trail), folder] } });
  }
  function beginSubmission(file, target = null) {
    if (documentArchiveLevel) return;
    setSubmission({ file, target });
    setSubmissionPayload({ issuer: "", receiptDate: new Date().toISOString().slice(0, 10), amount: "", receiptNo: "", note: "" });
    contentRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
  }
  useEffect(() => {
    if (initialSubmission?.file?.id && initialSubmission.target) beginSubmission(initialSubmission.file, initialSubmission.target);
  }, [initialSubmission]);

  async function submitExistingFile(event) {
    event.preventDefault();
    if (documentArchiveLevel || !submission?.target || busyFileId || saving) return;
    const result = await onSubmitDocument?.(submission.file, submission.target, submissionPayload);
    if (result) setSubmission(null);
  }
  const canCreate = Boolean(
    !documentArchiveLevel && !computerLevel && currentFolder?.id
    && currentFolder?.permissions?.write
    && !currentFolder?.readOnly
    && currentFolder?.kind !== "DOCUMENTS"
    && onCreateFolder,
  );
  const canUpload = Boolean(
    (documentArchiveLevel ? documentArchiveCanUpload && !currentFolder && onUploadFiles : !computerLevel && currentFolder?.id
    && (currentFolder?.permissions?.write || currentFolder?.permissions?.deposit)
    && !currentFolder?.readOnly
    && currentFolder?.kind !== "DOCUMENTS"
    && onUploadFiles),
  );
  const searchingActive = searchQuery.trim().length >= 2;
  const resultFolders = searchResults?.folders || [];
  const resultFiles = searchResults?.files || [];

  useEffect(() => {
    setConnectionsOpen(initialConnectionsOpen);
    setComputerExpanded(true);
    setDriveExpanded(!computerLevel && !documentArchiveLevel);
    setDocumentArchiveExpanded(documentArchiveLevel);
  }, [ownerKey, initialConnectionsOpen]);

  useEffect(() => {
    if (documentArchiveLevel) { setDocumentArchiveExpanded(true); setDriveExpanded(false); }
    else if (!computerLevel) setDriveExpanded(true);
  }, [computerLevel, documentArchiveLevel]);

  function toggleDocumentArchiveTree() {
    if (documentArchiveExpanded) setDocumentArchiveExpanded(false);
    else { setDocumentArchiveExpanded(true); void onLoadDocumentArchiveTree?.(); }
  }

  function toggleDriveTree() {
    if (driveExpanded) setDriveExpanded(false);
    else {
      setDriveExpanded(true);
      void onLoadDriveTree?.();
    }
  }

  useEffect(() => {
    setCreating(false);
    setFolderName("");
    setUploading(false);
    replacePendingUploads([]);
    preparingUploadRef.current = false; setPreparingUpload(false);
    setRestoredUploads(false); setUploadQueueWarning(""); setPersistingUploads(false);
    setDragging(false);
    setInspectedFile(null);
    setSelectedFileId(null);
    setSelectedFolderId(null);
    setStartOpen(false);
    setContext(null); setSubmission(null); setDragNotice("");
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [currentFolder?.id, token, ownerKey, computerLevel, documentsLevel, documentArchiveLevel]);

  useEffect(() => {
    if (!archiveIntake || !token || !documentArchiveUploadQueue) {
      setRestoringUploads(false);
      if (archiveIntake && token && !documentArchiveUploadQueue) setUploadQueueWarning(queueWarning);
      return;
    }
    const context = uploadContext;
    const current = () => context.active && uploadContextRef.current === context;
    setRestoringUploads(true);
    const restored = queueWritesRef.current.catch(() => undefined).then(() => documentArchiveUploadQueue.list()).then(entries => {
      if (!current()) return;
      const existing = new Set(pendingUploadsRef.current.map(entry => entry.id));
      const additional = entries.filter(entry => !existing.has(entry.id));
      if (additional.length) {
        replacePendingUploads(current => [...current, ...additional]);
        setRestoredUploads(true); setUploading(true);
      }
    }).catch(() => { if (current()) setUploadQueueWarning(queueWarning); }).finally(() => { if (current()) setRestoringUploads(false); });
    queueWritesRef.current = restored;
  }, [archiveIntake, documentArchiveUploadQueue, token, uploadContext]);

  // One camera image at a time bounds peak memory on phones. A restored or
  // already submitted job has an immutable payload and no photo alternatives.
  const nextPhoto = archiveIntake && !uploadBusy && canUpload
    ? pendingUploads.find(entry => entry.photo?.status === "waiting") : null;
  const photoId = nextPhoto?.id;
  const photoSource = nextPhoto?.photo?.original;
  useEffect(() => {
    if (!photoId || !photoSource) return;
    const controller = new AbortController();
    const context = uploadContext;
    const finish = result => {
      if (controller.signal.aborted || preparingUploadRef.current || !context.active ||
          uploadContextRef.current !== context) return;
      const row = pendingUploadsRef.current.find(entry => entry.id === photoId);
      if (row?.photo?.original !== photoSource || row.photo.status !== "waiting") return;
      replacePendingUploads(entries => entries.map(entry => entry === row
        ? {...entry, photo:{original:photoSource,...result}} : entry));
    };
    const timer = setTimeout(() => {
      finish({status:"failed"});
      controller.abort();
    }, 55_000);
    loadPhotoPdf(photoSource,controller.signal).then(result => {
      const {pdf,preview,reference,searchable} = result;
      if (!(pdf instanceof File) || !pdf.size || pdf.type !== "application/pdf" ||
          !(preview instanceof Blob) || !preview.size || preview.type !== "image/jpeg" ||
          !(reference instanceof Blob) || !reference.size || !["image/jpeg","image/png","image/webp"].includes(reference.type)) {
        finish({status:"failed"});
        return;
      }
      finish({status:"ready",pdf,preview,reference,searchable:searchable === true});
    }).catch(error => finish({status:error?.code === "DOCUMENT_PHOTO_PDF_TOO_LARGE" ? "oversize" : "failed"}))
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [uploadContext, photoId, photoSource]);

  const consumedImport = useRef(0);
  useEffect(() => {
    if (initialUploadOpen && canUpload && consumedImport.current !== initialUploadOpen) {
      consumedImport.current = initialUploadOpen; setUploading(true);
    }
  }, [initialUploadOpen, canUpload, currentFolder?.id]);

  useEffect(() => {
    setInspectedFile(null);
    setSelectedFileId(null);
    setSelectedFolderId(null);
  }, [searchQuery]);

  useEffect(() => {
    if (!startOpen) return undefined;
    function dismiss(event) {
      if (!startRef.current?.contains(event.target) && !startPanelRef.current?.contains(event.target)) setStartOpen(false);
    }
    function escape(event) {
      if (event.key === "Escape") {
        setStartOpen(false);
        startRef.current?.focus();
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [startOpen]);

  function startAction(action) {
    setStartOpen(false);
    startRef.current?.focus();
    action?.();
  }

  function showCreateFolder() {
    if (!canCreate) return;
    setCreating(true);
    contentRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
  }

  function showUpload() {
    if (!canUpload || uploadBusy) return;
    setUploading(true);
    contentRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
    fileInputRef.current?.click();
  }

  function goBack() {
    if (onBack) {
      onBack();
      return;
    }
    if (searchingActive || searchQuery) {
      onSearchQueryChange?.("");
    } else if (trail.length > 1) {
      onOpenTrail?.(trail.length - 2);
    } else {
      onOpenRoot?.();
    }
  }

  async function submitFolder(event) {
    event.preventDefault();
    if (!folderName.trim() || saving || !canCreate) return;
    const created = await onCreateFolder?.(folderName);
    if (created) {
      setFolderName("");
      setCreating(false);
    }
  }

  function addFiles(fileList) {
    if (!canUpload || uploadBusy || preparingUploadRef.current) return;
    const selected = Array.from(fileList || []);
    if (!selected.length) return;
    if (archiveIntake && typeof globalThis.crypto?.randomUUID !== "function") {
      setDragNotice("Der Uploadauftrag konnte in diesem Browser nicht angelegt werden. Bitte aktualisiere den Browser."); return;
    }
    const additional = selected.map((file) => ({
        id: archiveIntake ? globalThis.crypto.randomUUID() : `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(36).slice(2)}`,
        file,
        displayName: initialDisplayName(file),
        ...(archiveIntake && canConvertPhoto(file) ? {photo:{original:file,status:"waiting"}} : {}),
      }));
    replacePendingUploads(current => [...current, ...additional]);
    void writeUploadQueue(queue => queue.upsert(additional.map(uploadPayload)));
    setUploading(true);
  }

  async function submitUploads(event) {
    event.preventDefault();
    if (!pendingUploadsRef.current.length || uploadBusy || restoringUploads || preparingUploadRef.current || !canUpload) return;
    const context = uploadContext;
    const current = () => context.active && uploadContextRef.current === context;
    preparingUploadRef.current = true; setPreparingUpload(true);
    const selected = pendingUploadsRef.current.map(uploadPayload);
    // When the server response is lost, a retry must use the exact same bytes.
    if (archiveIntake) replacePendingUploads(selected);
    try {
      await writeUploadQueue(queue => queue.upsert(selected));
      if (!current()) return;
      const uploaded = await onUploadFiles?.(selected);
      if (!current()) return;
      if (uploaded === true || uploaded?.ok === true) {
        replacePendingUploads([]);
        setUploading(false); setRestoredUploads(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      } else if (uploaded?.completedIds?.length) {
        replacePendingUploads(current => current.filter(entry => !uploaded.completedIds.includes(entry.id)));
      }
    } finally {
      if (current()) { preparingUploadRef.current = false; setPreparingUpload(false); }
    }
  }

  function updatePendingName(id, displayName) {
    if (uploadBusy || preparingUploadRef.current) return;
    replacePendingUploads(current => current.map(entry => entry.id === id ? { ...entry, displayName } : entry));
    const entry = pendingUploadsRef.current.find(entry => entry.id === id);
    if (entry?.displayName.trim()) void writeUploadQueue(queue => queue.upsert([uploadPayload(entry)]));
  }

  function choosePhotoVariant(id, usePdf) {
    if (!archiveIntake || uploadBusy || preparingUploadRef.current) return;
    const entry = pendingUploadsRef.current.find(item => item.id === id);
    if (entry?.photo?.status !== "ready") return;
    const file = usePdf ? entry.photo.pdf : entry.photo.original;
    if (entry.file === file) return;
    const changed = {...entry, file};
    replacePendingUploads(entries => entries.map(item => item === entry ? changed : item));
    const payload = uploadPayload(changed);
    if (!payload.displayName.trim()) payload.displayName = initialDisplayName(file);
    void writeUploadQueue(queue => queue.upsert([payload]));
  }

  function removePending(id) {
    if (uploadBusy || preparingUploadRef.current) return;
    replacePendingUploads(current => current.filter(entry => entry.id !== id));
    void writeUploadQueue(queue => queue.remove([id]));
  }

  function discardUploads() {
    if (uploadBusy || preparingUploadRef.current) return;
    const ids = pendingUploadsRef.current.map(entry => entry.id);
    replacePendingUploads([]); setUploading(false); setRestoredUploads(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
    void writeUploadQueue(async queue => { for (let offset = 0; offset < ids.length; offset += 100) await queue.remove(ids.slice(offset, offset + 100)); });
  }

  const desktopFolders = searchingActive ? resultFolders : computerLevel ? [] : entries;
  const desktopFiles = searchingActive ? resultFiles : computerLevel ? [] : files;
  const visibleShared = !computerLevel && !currentFolder && !searchingActive ? sharedEntries : [];
  const selectFile = (file, trigger) => {
    setSelectedFileId(file.id);
    setSelectedFolderId(null);
    selectedFileTriggerRef.current = trigger;
  };
  const inspectFile = (file, trigger, initiallyEditing = false) => {
    selectFile(file, trigger);
    inspectedTriggerRef.current = trigger;
    setInspectedFile({ file, canRename: !searchingActive && Boolean(onRenameFile), initiallyEditing,
      requestId: ++detailRequestRef.current });
    contentRef.current?.scrollTo?.({ top: 0, behavior: "smooth" });
  };
  const savedDrives = [
    ...networkDrives.map(connection => ({ connection, provider: "smb", label: "SMB", onOpen: onOpenNetworkDrive })),
    ...nextcloudDrives.map(connection => ({ connection, provider: "nextcloud", label: "Nextcloud", onOpen: onOpenNextcloudDrive })),
    ...transferDrives.map(connection => ({ connection, provider: "transfer", label: String(connection.protocol).toUpperCase(), onOpen: onOpenTransferDrive })),
    ...webdavDrives.map(connection => ({ connection, provider: "webdav", label: "WebDAV", onOpen: onOpenWebdavDrive })),
    ...usbDrives.map(connection => ({ connection, provider: "usb", label: "Server-USB", onOpen: onOpenUsbDrive })),
    ...cloudDrives.map(connection => ({ connection, provider: "cloud", label: ({ onedrive: "OneDrive", google: "Google Drive", dropbox: "Dropbox", box: "Box" })[connection.provider], onOpen: onOpenCloudDrive })),
    ...localDrives.map(connection => ({ connection, provider: "local", label: connection.storage === "browser" ? "App-Ordner in diesem Browser" : connection.kind === "icloud" ? "iCloud-Ordner auf diesem Gerät" : "Geräteordner", onOpen: onOpenLocalDrive })),
  ];
  const remoteIcon = (provider, connection) => provider === "nextcloud" ? <ProviderIcon provider={{ id: "nextcloud", color: "#51b5f1" }} />
    : provider === "webdav" ? <ProviderIcon provider={{ id: "webdav", color: "#72bb86" }} />
    : provider === "usb" ? <ProviderIcon provider={{ id: "usb", color: "#f6c451" }} />
    : provider === "cloud" ? <ProviderIcon provider={{ id: connection.provider, color: "#68b2ed" }} />
    : provider === "local" ? <ProviderIcon provider={{ id: connection.kind === "icloud" ? "icloud" : "app", color: "#68b2ed" }} />
    : provider === "transfer" ? <ProviderIcon provider={{ id: connection.protocol === "sftp" ? "sftp" : "ftp", color: connection.protocol === "sftp" ? "#f19c67" : "#6cd4e5" }} /> : "▰";
  const desktopItems = [
    ...(computerLevel && !searchingActive ? [
      { id: "drive:archive", title: "Festplatte", typeLabel: "Laufwerk", content: <ArchiveDrive onOpen={onOpenDrive} openMode={openMode} selected={selectedFolderId === "drive:archive"} onSelect={() => selectFolder()} /> },
      ...(myDocuments ? [{ id: "documents:alias", title: "Meine Dokumente", typeLabel: "Ordner", content: <FolderCard folder={myDocuments} onOpen={onOpenFolder} onContext={folderContext} openMode={openMode} selected={selectedFolderId === myDocuments.id} onSelect={selectFolder} /> }] : []),
      ...savedDrives.map(({ connection, provider, label, onOpen }) => ({ id: `${provider}:${connection.id}`, title: connection.name, typeLabel: label + "-Laufwerk",
        content: <button type="button" className={`member-desktop-icon${selectedFolderId === `${provider}:${connection.id}` ? " is-selected" : ""}`}
          aria-label={`${connection.name} öffnen`} aria-pressed={selectedFolderId === `${provider}:${connection.id}`}
          title={`Gespeicherte ${label}-Verbindung`} disabled={!onOpen}
          onClick={event => { setSelectedFolderId(`${provider}:${connection.id}`); setSelectedFileId(null); if (activatesExplorerEntry(event, openMode)) onOpen?.(connection); }}
          onDoubleClick={event => { if (activatesExplorerEntry(event, openMode, "double")) onOpen?.(connection); }}>
          <span className="member-desktop-icon__art" aria-hidden="true">{remoteIcon(provider, connection)}</span><strong>{connection.name}</strong>
          <small>{label} · {connection.available === false ? "Nicht verfügbar" : connection.reconnectRequired ? "Erneute Anmeldung erforderlich" : connection.readOnly ? "Nur lesen" : provider === "local" ? "Dieses Gerät" : provider === "usb" ? "Bonni-Server" : "Netzwerkfestplatte"}</small>
        </button> })),
    ] : []),
    ...desktopFolders.map((folder) => ({
      id: `folder:${folder.id}`,
      title: folder.name || "Ordner", typeLabel: "Ordner", modifiedLabel: explorerModified(folder.updatedAt || folder.modifiedAt, desktopPreferences?.locale),
      content: <FolderCard folder={folder} onOpen={searchingActive ? onOpenSearchFolder || onOpenFolder : onOpenFolder} onContext={folderContext} openMode={openMode} selected={selectedFolderId === folder.id} onSelect={selectFolder} />,
    })),
    ...desktopFiles.map((file) => ({
      id: `file:${file.id}`,
      title: file.displayName || "Datei", typeLabel: explorerFileType(file.displayName || file.originalName), sizeLabel: explorerSize(file.sizeBytes, desktopPreferences?.locale), modifiedLabel: explorerModified(file.updatedAt || file.modifiedAt, desktopPreferences?.locale),
      content: <FileCard file={file} busy={busyFileId === file.id} selected={selectedFileId === file.id} openMode={openMode} locale={desktopPreferences?.locale}
        onSelect={selectFile} onDownload={onDownloadFile} onOpenArchive={onOpenArchive} onInspect={inspectFile} onContext={fileContext}
        onPrepareDrag={onPrepareFileDrag} onDragNotice={setDragNotice} ownerKey={ownerKey} submissionState={submissionStates[file.id]} />,
    })),
    ...visibleShared.map((folder) => ({
      id: `shared:${folder.id}`,
      title: folder.name || "Geteilter Ordner", typeLabel: "Freigegebener Ordner", modifiedLabel: explorerModified(folder.updatedAt || folder.modifiedAt, desktopPreferences?.locale),
      content: <FolderCard folder={{ ...folder, shared: true }} onOpen={onOpenFolder} onContext={folderContext} openMode={openMode} selected={selectedFolderId === folder.id} onSelect={selectFolder} />,
    })),
  ];
  const selectedFile = desktopFiles.find((file) => file.id === selectedFileId) || null;
  const eligible = file => documentArchiveLevel && onEditBusiness && validArchiveBusiness(file?.business);
  const businessSelection = archiveIntake ? newDocument : selectedFile;
  const showBusiness = eligible(businessSelection);
  const editBusiness = file => {
    const current = archiveIntake ? newDocument : desktopFiles.find(item => item.id === file?.id);
    if (!current || current.id !== file?.id || !eligible(current) || loading || saving) return;
    setInspectedFile(null);
    onEditBusiness(current);
  };
  const selectedFileBusy = loading || saving || Boolean(selectedFile && busyFileId === selectedFile.id);
  const canRenameSelected = Boolean(!documentArchiveLevel && selectedFile?.canRename && !searchingActive && onRenameFile && !selectedFileBusy);
  const canCopyFile = file => Boolean(file?.canCopy === true && file?.permissions?.read !== false && file?.permissions?.copy !== false && onCopyFile && !loading && !saving && busyFileId !== file?.id);
  const canCopySelected = canCopyFile(selectedFile);
  const canPasteHere = Boolean(!documentArchiveLevel && !computerLevel && currentFolder?.permissions?.write && !currentFolder?.readOnly && canPasteReference && onPasteReference && !loading && !saving);
  const showSelectedDetails = (initiallyEditing = false) => {
    if (selectedFile) inspectFile(selectedFile, selectedFileTriggerRef.current, initiallyEditing);
  };
  const menus = [
    { id: "file", label: "Datei", items: [
      { id: "new-window", label: "Neues Fenster", disabled: typeof onOpenNewWindow !== "function" || loading || saving,
        onSelect: onOpenNewWindow },
      ...(windowed ? [
        { id: "computer", label: "Arbeitsplatz", disabled: !onOpenComputer || loading || saving, onSelect: onOpenComputer },
        { id: "drive", label: "Festplatte öffnen", disabled: !onOpenDrive || loading || saving, onSelect: onOpenDrive },
      ] : [{ id: "root", label: "Meine Ablage", disabled: !onOpenRoot || loading || saving, onSelect: onOpenRoot }]),
      { id: "create", label: "Neuer Ordner …", disabled: !canCreate || loading || saving, onSelect: showCreateFolder },
      { id: "upload", label: "Dateien hochladen …", disabled: !canUpload || loading || uploadBusy, onSelect: () => showUpload() },
      { id: "download", label: "Herunterladen", disabled: !selectedFile || !onDownloadFile || selectedFileBusy,
        onSelect: () => onDownloadFile?.(selectedFile) },
      { id: "open-archive", label: "Mit 7-Zip öffnen", disabled: !selectedFile || !isSupportedArchive(selectedFile) || !onOpenArchive || selectedFileBusy,
        onSelect: () => onOpenArchive?.(selectedFile) },
    ] },
    { id: "edit", label: "Bearbeiten", items: [
      { id: "copy", label: "Kopieren", disabled: !canCopySelected, onSelect: () => onCopyFile?.(selectedFile) },
      { id: "paste", label: "Einfügen", disabled: !canPasteHere, onSelect: () => onPasteReference?.() },
      { id: "rename", label: "Anzeigenamen ändern …", disabled: !canRenameSelected, onSelect: () => showSelectedDetails(true) },
      { id: "clear-selection", label: "Auswahl aufheben", disabled: !selectedFile && !selectedFolderId,
        onSelect: () => { setSelectedFileId(null); setSelectedFolderId(null); setInspectedFile(null); } },
    ] },
    { id: "view", label: "Ansicht", items: [
      ...explorerViewMenuItems(viewMode, setViewMode),
    ] },
    { id: "extras", label: "Extras", items: [
      { id: "folder-options", label: "Ordneroptionen …", disabled: !onOpenFolderOptions, onSelect: onOpenFolderOptions },
      { id: "data-update", label: "Daten Update", disabled: !canUpload || loading || uploadBusy, onSelect: () => showUpload() },
      ...(documentArchiveLevel && onEditBusiness ? [
        { id: "business", label: "Dokumentart und Freigabe …", disabled: !showBusiness || selectedFileBusy,
          onSelect: () => editBusiness(businessSelection) },
      ] : [
        { id: "submit-document", label: "Einreichen bei …", disabled: documentArchiveLevel || !selectedFile || !documentTargets.length || selectedFileBusy,
          onSelect: () => beginSubmission(selectedFile) },
      ]),
      { id: "connect", label: "Verbinden", onSelect: () => setConnectionsOpen(true) },
      { id: "details", label: "Dateiinformationen", disabled: !selectedFile || selectedFileBusy,
        onSelect: () => showSelectedDetails() },
    ] },
  ];
  const searchField = <label className="member-file-storage-search">
    <span aria-hidden="true">⌕</span>
    <input ref={searchInputRef} type="search" value={searchQuery}
      onChange={(event) => onSearchQueryChange?.(event.target.value)} placeholder="Suche"
      aria-label="Dateiablage durchsuchen" title={documentArchiveLevel ? "Aktuellen Ordner durchsuchen" : "Eigene Ablage durchsuchen"} />
    {searching ? <span className="member-file-storage-search__status">Suche …</span> : null}
    {searchQuery ? <button type="button" onClick={() => onSearchQueryChange?.("")} aria-label="Suche leeren">×</button> : null}
  </label>;
  const treeNodes = [...new Map([...rootEntries, ...sharedEntries.map((folder) => ({ ...folder, shared: true }))]
    .map((folder) => [folder.id, folder])).values()];
  const treeFolders = <CompactFolderTree nodes={treeNodes} getKey={(folder) => folder.id}
    scopeKey={`${ownerKey || ""}:archive`} selectedKey={currentFolder?.id}
    loadChildren={onLoadTreeChildren} onOpen={(folder) => (onOpenSearchFolder || onOpenFolder)?.(folder)}
    onContextMenu={(folder, event) => { event.preventDefault(); folderContext(folder, event.clientX, event.clientY, event.currentTarget, true); }} />;

  return (
    <section className={`member-page-frame member-file-storage${windowed ? " is-windowed" : ""}${desktopPreferences?.iconSize === "small" ? " has-small-icons" : ""}`} aria-label={documentArchiveLevel ? "Dokumentenablage" : windowed ? "Arbeitsplatz" : "Dashboard"}>
      <div className="member-file-storage-menu-row">
        <ExplorerMenubar menus={menus} resetKey={`${ownerKey || ""}:${documentArchiveLevel ? "document-archive" : "archive"}:${computerLevel ? "computer" : currentFolder?.id || "root"}`} />
        {searchField}
      </div>
      <div className="member-file-storage-toolbar">
        <button type="button" className="member-file-storage-tool" onClick={goBack}
          disabled={loading || saving || !(canGoBack ?? Boolean(currentFolder || searchQuery))} aria-label="Zurück">
          <span aria-hidden="true">←</span><span className="member-file-storage-tool__label">Zurück</span>
        </button>
        <button type="button" className="member-file-storage-tool" onClick={onForward}
          disabled={loading || saving || !canGoForward || !onForward} aria-label="Vor">
          <span aria-hidden="true">→</span><span className="member-file-storage-tool__label">Vor</span>
        </button>
        <span className="member-file-storage-address-label">Adresse</span>
        <nav className="member-file-storage-breadcrumb" aria-label="Dateipfad">
          {documentArchiveLevel ? <>
            <button type="button" onClick={onOpenDocumentArchive || onOpenRoot} className={!currentFolder ? "is-current" : ""}>Dokumentenablage</button>
            {documentsLevel && <><span aria-hidden="true">{pathSeparator}</span><button type="button" onClick={onOpenDocuments} className="is-current">Meine Dokumente</button></>}
          </> : windowed ? <>
            <button type="button" onClick={onOpenComputer} className={computerLevel ? "is-current" : ""}>Arbeitsplatz</button>
            {!computerLevel && <>
              <span aria-hidden="true">{pathSeparator}</span>
              <button type="button" onClick={onOpenRoot} className={!currentFolder ? "is-current" : ""}>Festplatte</button>
              {documentsLevel && <><span aria-hidden="true">{pathSeparator}</span><button type="button" onClick={onOpenDocuments} className="is-current">Meine Dokumente</button></>}
            </>}
          </> : <button type="button" onClick={onOpenRoot} className={!currentFolder ? "is-current" : ""}>
            <span aria-hidden="true">⌂</span>
            Dateiablage
          </button>}
          {trail.map((folder, index) => (
            <span className="member-file-storage-breadcrumb__part" key={folder.id}>
              <span aria-hidden="true">{pathSeparator}</span>
              <button
                type="button"
                className={index === trail.length - 1 ? "is-current" : ""}
                onClick={() => onOpenTrail?.(index)}
              >
                {folder.name}
              </button>
            </span>
          ))}
        </nav>
      </div>
      <div className={`member-file-storage-workspace${showFolders ? " has-folder-tree" : ""}`}>
        {showFolders ? (
          <nav className="member-file-storage-tree" aria-label={windowed ? "Ordner" : "Ordnerübersicht"} id="member-file-storage-folders">
            <h3 className="member-file-storage-tree__title">Ordner</h3>
            <div className="member-file-storage-tree-row">
              <button type="button" className="member-file-storage-tree-toggle" aria-label={documentArchiveExpanded ? "Dokumentenablage reduzieren" : "Dokumentenablage erweitern"}
                aria-expanded={documentArchiveExpanded} aria-controls="member-file-storage-document-archive-group" disabled={documentArchiveTreeLoading || !onLoadDocumentArchiveTree}
                onClick={toggleDocumentArchiveTree}><span aria-hidden="true">{documentArchiveExpanded ? "−" : "+"}</span></button>
              <button type="button" aria-label="Dokumentenablage anzeigen" className={documentArchiveLevel ? "is-current" : ""}
                disabled={!onOpenDocumentArchive || loading || saving} onClick={onOpenDocumentArchive}>
                <ProtectedFolderIcon locked /><span>Dokumentenablage</span>
              </button>
            </div>
            {documentArchiveExpanded && <div className="member-file-storage-tree-group" role="group" aria-label="Dokumentenablage" id="member-file-storage-document-archive-group" aria-busy={documentArchiveTreeLoading}>
              {documentArchiveTreeLoading ? <span className="member-file-storage-tree-loading" role="status">Ordner werden geladen …</span> : <CompactFolderTree nodes={documentArchiveEntries} getKey={(folder) => folder.id}
                scopeKey={`${ownerKey || ""}:document-archive`} selectedKey={documentArchiveLevel ? currentFolder?.id : null}
                loadChildren={onLoadTreeChildren} onOpen={(folder) => (onOpenSearchFolder || onOpenFolder)?.(folder)} />}
            </div>}
            {windowed ? <>
              <div className="member-file-storage-tree-row">
                <button type="button" className="member-file-storage-tree-toggle" aria-label={computerExpanded ? "Arbeitsplatz reduzieren" : "Arbeitsplatz erweitern"}
                  aria-expanded={computerExpanded} aria-controls="member-file-storage-computer-group" onClick={() => setComputerExpanded((value) => !value)}><span aria-hidden="true">{computerExpanded ? "−" : "+"}</span></button>
                <button type="button" aria-label="Arbeitsplatz anzeigen" className={computerLevel ? "is-current" : ""} onClick={onOpenComputer}><span aria-hidden="true">▣</span> Arbeitsplatz</button>
              </div>
              {computerExpanded && <div className="member-file-storage-tree-group" role="group" aria-label="Arbeitsplatz" id="member-file-storage-computer-group">
                {savedDrives.map(({ connection, provider, onOpen }) => <button type="button" key={`${provider}-${connection.id}`} onClick={() => onOpen?.(connection)} disabled={!onOpen}>
                  <span aria-hidden="true">{remoteIcon(provider, connection)}</span><span>{connection.name}</span></button>)}
                {myDocuments && <CompactFolderTree nodes={[myDocuments]} getKey={(folder) => folder.id}
                  scopeKey={`${ownerKey || ""}:documents`} selectedKey={documentsLevel ? myDocuments.id : currentFolder?.id}
                  loadChildren={onLoadTreeChildren} onOpen={(folder) => (onOpenSearchFolder || onOpenFolder)?.(folder)}
                  onContextMenu={(folder, event) => { event.preventDefault(); folderContext(folder, event.clientX, event.clientY, event.currentTarget, true); }} />}
                <div className="member-file-storage-tree-row">
                  <button type="button" className="member-file-storage-tree-toggle" aria-label={driveExpanded ? "Festplatte reduzieren" : "Festplatte erweitern"}
                    aria-expanded={driveExpanded} aria-controls="member-file-storage-drive-group" disabled={treeLoading} onClick={toggleDriveTree}><span aria-hidden="true">{driveExpanded ? "−" : "+"}</span></button>
                  <button type="button" aria-label="Festplatte anzeigen" className={!documentArchiveLevel && !computerLevel && !currentFolder ? "is-current" : ""} onClick={onOpenDrive}><span aria-hidden="true">▰</span> Festplatte</button>
                </div>
                {driveExpanded && <div className="member-file-storage-tree-group" role="group" aria-label="Festplatte" id="member-file-storage-drive-group" aria-busy={treeLoading}>
                  {treeLoading ? <span className="member-file-storage-tree-loading" role="status">Ordner werden geladen …</span> : treeFolders}
                </div>}
              </div>}
            </> : <>
              <button type="button" className={!currentFolder ? "is-current" : ""} onClick={onOpenRoot}><span aria-hidden="true">🗄️</span> Meine Ablage</button>
              {treeFolders}
            </>}
            <FolderTreeTrashButton onOpenTrash={onOpenTrash} />
          </nav>
        ) : null}
        <div className={`member-page-frame__content member-file-storage__content${dragging ? " is-dragging" : ""}`} ref={contentRef}
          onKeyDown={event => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey || event.target.closest("input, textarea, select, [contenteditable='true']")) return;
            const key = event.key.toLowerCase();
            if (key === "c" && canCopySelected) { event.preventDefault(); onCopyFile?.(selectedFile); }
            else if (key === "v" && canPasteHere) { event.preventDefault(); onPasteReference?.(); }
          }}
          onContextMenu={(event) => {
            if (event.target.closest("button, input, textarea, form")) return;
            event.preventDefault(); setContext({ kind: "background", x: event.clientX, y: event.clientY });
          }}
          onDragEnter={(event) => { if (Array.from(event.dataTransfer?.types || []).includes("Files")) { event.preventDefault(); if (canUpload) setDragging(true); } }}
          onDragOver={(event) => { if (Array.from(event.dataTransfer?.types || []).includes("Files")) { event.preventDefault(); event.dataTransfer.dropEffect = canUpload && !uploadBusy ? "copy" : "none"; } }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); }}
          onDrop={(event) => {
            if (!Array.from(event.dataTransfer?.types || []).includes("Files")) return;
            event.preventDefault(); event.stopPropagation(); setDragging(false);
            if (canUpload && !uploadBusy) addFiles(event.dataTransfer.files);
            else setDragNotice("In diesem Ordner können keine Dateien hochgeladen werden.");
          }}>
        {dragging && canUpload && <div className="member-file-storage-drop-overlay" aria-hidden="true">{documentArchiveLevel ? "Dateien automatisch einsortieren" : "Dateien in diesem Ordner ablegen"}</div>}
        {documentArchiveLevel && onEditBusiness && (desktopFiles.some(eligible) || showBusiness) && !loading && !uploading ? (
          <div className="archive-business-actions">
            <span>{showBusiness
              ? [businessSelection.displayName, archiveKinds[businessSelection.business.kind], archiveAccess(businessSelection.business)].filter(Boolean).join(" · ")
              : "Wähle ein Dokument für die Zuordnung oder Lesefreigabe."}</span>
            <button type="button" className="archive-business-action" disabled={!showBusiness || selectedFileBusy}
              onClick={() => editBusiness(businessSelection)} aria-haspopup="dialog">Dokumentart und Freigabe</button>
          </div>
        ) : archiveIntake && canUpload && !loading && !uploading && desktopItems.length ? (
          <div className="archive-business-actions">
            <span>Bons, Rechnungen und Verträge bleiben bis zur Freigabe privat.</span>
            <button className="archive-business-action" type="button" disabled={uploadBusy} onClick={showUpload}>Dateien hochladen</button>
            <button className="archive-business-action" type="button" disabled={uploadBusy} onClick={() => cameraRef.current?.click()}>Foto aufnehmen</button>
          </div>
        ) : <div className="member-file-storage-status">
          <span>{searchingActive ? `Suche nach „${searchQuery.trim()}“ · ${resultFolders.length + resultFiles.length} Ergebnisse` : computerLevel ? `${1 + savedDrives.length} ${savedDrives.length ? "Laufwerke" : "Laufwerk"}${myDocuments ? " · Meine Dokumente" : ""}` : currentFolder ? `${folderTypeLabel(currentFolder)} · ${accessLabel(currentFolder)}` : `${desktopItems.length} ${desktopItems.length === 1 ? "Element" : "Elemente"}`}</span>
          <small>{searchingActive ? documentArchiveLevel ? "Aktueller Ordner" : "Gesamte Ablage" : computerLevel ? "Festplatte öffnen" : "Symbole am Griff anordnen"}</small>
        </div>}
        {error ? <div className="member-file-storage-message is-error" role="alert">{error}</div> : null}
        {computerLevel && networkDrivesLoading && <div className="member-file-storage-message" role="status">Netzwerkverbindungen werden geladen …</div>}
        {computerLevel && networkDrivesError && <div className="member-file-storage-message" role="status">{networkDrivesError}</div>}
        {computerLevel && nextcloudDrivesLoading && <div className="member-file-storage-message" role="status">Nextcloud-Verbindungen werden geladen …</div>}
        {computerLevel && nextcloudDrivesError && <div className="member-file-storage-message" role="status">{nextcloudDrivesError}</div>}
        {computerLevel && transferDrivesLoading && <div className="member-file-storage-message" role="status">FTP-/SFTP-Verbindungen werden geladen …</div>}
        {computerLevel && transferDrivesError && <div className="member-file-storage-message" role="status">{transferDrivesError}</div>}
        {computerLevel && webdavDrivesLoading && <div className="member-file-storage-message" role="status">WebDAV-Verbindungen werden geladen …</div>}
        {computerLevel && usbDrivesLoading && <div className="member-file-storage-message" role="status">Server-USB-Laufwerke werden geladen …</div>}
        {computerLevel && usbDrivesError && <div className="member-file-storage-message" role="status">{usbDrivesError}</div>}
        {computerLevel && cloudDrivesLoading && <div className="member-file-storage-message" role="status">Cloud-Verbindungen werden geladen …</div>}
        {computerLevel && cloudDrivesError && <div className="member-file-storage-message" role="status">{cloudDrivesError}</div>}
        {computerLevel && localDrivesError && <div className="member-file-storage-message" role="status">{localDrivesError}</div>}
        {computerLevel && webdavDrivesError && <div className="member-file-storage-message" role="status">{webdavDrivesError}</div>}
        {notice ? <div className="member-file-storage-message is-success" role="status">{notice}</div> : null}
        {dragNotice ? <div className="member-file-storage-message" role="status">{dragNotice}</div> : null}
        {archiveToolsRequested && <div className="member-file-storage-message" role="status">7-Zip: Öffne ein ZIP-, RAR- oder 7z-Archiv in deiner Ablage. Du kannst ein Archiv auch zuerst hochladen.</div>}
        {archiveIntake && restoringUploads && <div className="member-file-storage-message" role="status">Upload-Warteschlange wird geladen …</div>}
        {archiveIntake && uploadQueueWarning && <div className="member-file-storage-message" role="status">{uploadQueueWarning}</div>}
        {uploadProgress && <div className="member-file-storage-progress" role="status" aria-live="polite">
          <progress value={uploadProgress.completed} max={uploadProgress.total} aria-label="Hochgeladene Dateien" />
          <span>{uploadProgress.completed} von {uploadProgress.total} Dateien gespeichert · {formatBytes(uploadProgress.completedBytes, desktopPreferences?.locale)} von {formatBytes(uploadProgress.totalBytes, desktopPreferences?.locale)}</span>
          <small>Aktuell: {uploadProgress.name}</small>
          {uploadProgress.recognitionStarted && <RecognitionProgress started={uploadProgress.recognitionStarted} />}
        </div>}
        {submission && <form className="member-file-storage-submission" onSubmit={submitExistingFile} aria-label="Dokument einreichen">
          <h3>„{submission.file.displayName || submission.file.originalName || "Dokument"}“ einreichen</h3>
          <label>Einreichen bei
            <select value={submission.target || ""} required onChange={(event) => setSubmission((value) => ({ ...value, target: event.target.value }))}>
              <option value="" disabled>Bitte auswählen</option>
              {documentTargets.map((target) => <option value={target.id} key={target.id} disabled={target.available === false}>{target.label}{target.available === false ? " – nicht verfügbar" : ""}</option>)}
            </select>
          </label>
          <div className="member-file-storage-submission__fields">
            <label>Aussteller<input value={submissionPayload.issuer} maxLength={120} required onChange={(event) => setSubmissionPayload((value) => ({ ...value, issuer: event.target.value }))} /></label>
            <label>Belegdatum<input type="date" value={submissionPayload.receiptDate} required onChange={(event) => setSubmissionPayload((value) => ({ ...value, receiptDate: event.target.value }))} /></label>
            <label>Betrag<input inputMode="decimal" pattern="[0-9]+([,.][0-9]{1,2})?" value={submissionPayload.amount} required onChange={(event) => setSubmissionPayload((value) => ({ ...value, amount: event.target.value }))} /></label>
            <label>Belegnummer<input value={submissionPayload.receiptNo} maxLength={80} onChange={(event) => setSubmissionPayload((value) => ({ ...value, receiptNo: event.target.value }))} /></label>
            <label className="member-file-storage-submission__note">Anlass / Verwendungszweck<textarea required={Boolean(submission.target)}  value={submissionPayload.note} maxLength={220} onChange={(event) => setSubmissionPayload((value) => ({ ...value, note: event.target.value }))} /></label>
          </div>
          <div className="member-file-storage-submission__actions"><button type="submit" disabled={!submission.target || saving || Boolean(busyFileId)}>Einreichen</button><button type="button" disabled={Boolean(busyFileId)} onClick={() => setSubmission(null)}>Abbrechen</button></div>
        </form>}
        {inspectedFile ? (
          <FileDetails
            locale={desktopPreferences?.locale}
            key={inspectedFile.requestId}
            file={desktopFiles.find((file) => file.id === inspectedFile.file.id) || inspectedFile.file}
            initiallyEditing={inspectedFile.initiallyEditing}
            busy={busyFileId === inspectedFile.file.id}
            onDownload={onDownloadFile}
            onOpenArchive={onOpenArchive}
            onEditBusiness={documentArchiveLevel && onEditBusiness ? editBusiness : undefined}
            onRename={!documentArchiveLevel && inspectedFile.canRename ? onRenameFile : undefined}
            onClose={() => {
              setInspectedFile(null);
              inspectedTriggerRef.current?.focus();
            }}
          />
        ) : null}

        {creating && canCreate ? (
          <form className="member-file-storage-create" onSubmit={submitFolder}>
            <label htmlFor="member-file-storage-folder-name">Neuen Unterordner anlegen</label>
            <div>
              <input
                id="member-file-storage-folder-name"
                value={folderName}
                onChange={(event) => setFolderName(event.target.value)}
                placeholder="Ordnername"
                maxLength={128}
                autoFocus
              />
              <button type="submit" disabled={!folderName.trim() || saving}>
                {saving ? "Wird erstellt …" : "Erstellen"}
              </button>
              <button
                type="button"
                className="is-secondary"
                onClick={() => {
                  setCreating(false);
                  setFolderName("");
                }}
                disabled={saving}
              >
                Abbrechen
              </button>
            </div>
          </form>
        ) : null}

        <input
          ref={fileInputRef}
          className="member-file-storage-native-input"
          type="file"
          disabled={!canUpload || uploadBusy}
          multiple
          onChange={(event) => addFiles(event.target.files)}
          tabIndex={-1}
        />

        {archiveIntake && canUpload && <input type="file" className="member-file-storage-native-input" ref={cameraRef}
          accept="image/jpeg,image/png,image/webp" capture="environment" aria-label="Kamera" tabIndex={-1}
          disabled={uploadBusy} onChange={event => { addFiles(event.target.files); event.target.value = ""; }} />}

        {uploading && canUpload ? (
          <form className="member-file-storage-upload" onSubmit={submitUploads} aria-label={archiveIntake ? "Upload-Warteschlange" : "Dateien hochladen"}>
            {archiveIntake && restoredUploads && pendingUploads.length > 0 && <div className="member-file-storage-message" role="status">
              <strong>Upload-Warteschlange wiederhergestellt.</strong> {pendingUploads.length} {pendingUploads.length === 1 ? "Datei wartet" : "Dateien warten"} auf die Übertragung. Mit „Fortsetzen“ prüft Bonni zuerst, welche Dateien bereits gespeichert wurden.
            </div>}
            <div
              className={`member-file-storage-dropzone ${dragging ? "is-dragging" : ""}`}
              onDragEnter={(event) => { event.preventDefault(); setDragging(true); }}
              onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
              onDragLeave={(event) => {
                event.preventDefault();
                if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false);
              }}
              onDrop={(event) => {
                event.preventDefault(); event.stopPropagation();
                setDragging(false);
                addFiles(event.dataTransfer.files);
              }}
            >
              <span aria-hidden="true">⇧</span>
              <strong>Dateien hier ablegen</strong>
              <small>oder <button type="button" disabled={uploadBusy} onClick={() => fileInputRef.current?.click()}>Dateien auswählen</button>
                {archiveIntake && <> · <button type="button" disabled={uploadBusy} onClick={() => cameraRef.current?.click()}>Foto aufnehmen</button></>}
              </small>
            </div>

            {pendingUploads.length ? (
              <div className="member-file-storage-upload__list">
                {pendingUploads.map((entry) => (
                  <div className="member-file-storage-upload__item" key={entry.id}>
                    <span aria-hidden="true">{fileIcon(entry.file)}</span>
                    <span>
                      <strong>{entry.file.name}</strong>
                      <small>{formatBytes(entry.file.size, desktopPreferences?.locale)}</small>
                    </span>
                    <label>
                      Anzeigename
                      <input
                        value={entry.displayName}
                        onChange={(event) => updatePendingName(entry.id, event.target.value)}
                        maxLength={180}
                        disabled={uploadBusy}
                        required
                      />
                    </label>
                    <button type="button" disabled={uploadBusy} onClick={() => removePending(entry.id)} aria-label={`${entry.file.name} entfernen`}>×</button>
                    {archiveIntake && entry.photo && <ArchivePhotoChoice
                      entry={entry.id === photoId ? {...entry,photo:{...entry.photo,status:"working"}} : entry}
                      disabled={uploadBusy}
                      formatSize={size => formatBytes(size, desktopPreferences?.locale)}
                      onChoose={usePdf => choosePhotoVariant(entry.id, usePdf)}
                    />}

                  </div>
                ))}
                <p>
                  {documentArchiveLevel ? "Bonni sortiert deine Dateien automatisch. Wenn Bonni Helfer verfügbar ist, prüft er den Inhalt von PDFs und Bildern. Freigaben vergibst du selbst." : "Die Dateien werden im aktuell geöffneten Ordner gespeichert."}
                </p>
                {archiveIntake && !uploadQueueWarning && <p role="status">{persistingUploads ? "Dateiauswahl wird für später gespeichert …" : "Dateiauswahl auf diesem Gerät gespeichert."} Nach der Übertragung, beim Verwerfen oder beim Abmelden wird sie entfernt.</p>}
              </div>
            ) : null}

            <div className="member-file-storage-upload__actions">
              <button
                type="submit"
                disabled={
                  uploadBusy || restoringUploads
                  || !pendingUploads.length
                  || pendingUploads.some((entry) => (
                    !entry.displayName.trim()
                  ))
                }
              >
                {saving ? "Wird übertragen …" : preparingUpload ? "Warteschlange wird gespeichert …" : archiveIntake && restoredUploads ? "Fortsetzen" : `${pendingUploads.length || "Keine"} ${pendingUploads.length === 1 ? "Datei" : "Dateien"} hochladen`}
              </button>
              <button
                type="button"
                className="is-secondary"
                onClick={discardUploads}
                disabled={uploadBusy || restoringUploads}
              >
                {archiveIntake ? "Verwerfen" : "Abbrechen"}
              </button>
            </div>
          </form>
        ) : null}

        {loading || searching ? (
          <div className="member-file-storage-state">
            <span className="member-file-storage-spinner" aria-hidden="true" />
            <strong>{searching ? "Dateiablage wird durchsucht …" : "Dateiablage wird geladen …"}</strong>
          </div>
        ) : desktopItems.length ? (
          <ExplorerItemsView viewMode={viewMode}
            items={desktopItems}
            ownerKey={ownerKey}
            folderKey={currentFolder?.id || "root"}
            arrangeable={!computerLevel && !searchingActive}
            onPersistenceChange={setPersistentLayout}
          />
        ) : searchingActive ? (
            <div className="member-file-storage-state">
              <span aria-hidden="true">⌕</span>
              <strong>Keine passenden Inhalte gefunden.</strong>
              <p>Gesucht wird nach Anzeigename, Originalname, Speichername und Ordner.</p>
            </div>
        ) : documentArchiveLevel && documentArchiveCanUpload ? !uploading && (
          <div className={`member-file-storage-archive-intake${dragging ? " is-dragging" : ""}`} aria-label="Dateien zur Dokumentenablage hinzufügen">
            <span className="member-file-storage-archive-intake__icon" aria-hidden="true">⇧</span>
            <strong>Deine Dokumentenablage ist noch leer.</strong>
            <p>Bonni sortiert deine Dateien automatisch. Kassenbons, Rechnungen und Verträge kannst du anschließend freigeben.</p>
            <div className="archive-business-actions">
              <button type="button" onClick={showUpload} disabled={uploadBusy}>Dateien hochladen</button>
              <button type="button" onClick={() => cameraRef.current?.click()} disabled={uploadBusy}>Foto aufnehmen</button>
            </div>
          </div>
        ) : (
          <div
            className={`member-file-storage-state ${canUpload && dragging ? "is-dragging" : ""}`}
            onDragEnter={canUpload ? (event) => { event.preventDefault(); setDragging(true); setUploading(true); } : undefined}
            onDragOver={canUpload ? (event) => event.preventDefault() : undefined}
            onDrop={canUpload ? (event) => { event.preventDefault(); event.stopPropagation(); addFiles(event.dataTransfer.files); setDragging(false); } : undefined}
          >
            <span aria-hidden="true">📂</span>
            <strong>Dieser Ordner ist noch leer.</strong>
            <p>{canUpload ? "Dateien hierher ziehen oder „Dateien hochladen“ wählen." : canCreate ? "Über „Neuer Ordner“ kann die Ablage gegliedert werden." : "Hier liegen derzeit keine Inhalte bereit."}</p>
          </div>
        )}

        </div>
      </div>
      <footer className="member-file-storage-taskbar" aria-label={windowed ? "Dateisuche und Status" : "Dateiablage Startleiste"}>
        {!windowed && <button
          type="button"
          className="member-file-storage-start"
          ref={startRef}
          aria-expanded={startOpen}
          aria-controls="member-file-storage-start-menu"
          onClick={() => setStartOpen((value) => !value)}
        >
          <span aria-hidden="true">▦</span> Start
        </button>}
        {!windowed && startOpen ? (
          <nav className="member-file-storage-start-menu" aria-label="Startmenü" id="member-file-storage-start-menu" ref={startPanelRef}>
            <button type="button" onClick={() => startAction(onOpenRoot)}><span aria-hidden="true">🗄️</span> Meine Ablage</button>
            <button type="button" onClick={() => startAction(toggleFolders)}><span aria-hidden="true">▤</span> Ordnerübersicht</button>
            <button type="button" onClick={() => startAction(() => searchInputRef.current?.focus())}><span aria-hidden="true">⌕</span> Suchen</button>
            {canCreate || canUpload ? <hr /> : null}
            {canCreate ? <button type="button" onClick={() => startAction(showCreateFolder)} disabled={loading || saving}><span aria-hidden="true">＋</span> Neuer Ordner</button> : null}
            {canUpload ? <button type="button" onClick={() => startAction(showUpload)} disabled={loading || saving}><span aria-hidden="true">⇧</span> Dateien hochladen</button> : null}
          </nav>
        ) : null}
        <span className="member-file-storage-layout-status">{documentArchiveLevel ? "Dokumentenablage" : viewMode !== "tiles" ? (viewMode === "details" ? "Details" : "Liste") : computerLevel ? "Arbeitsplatz" : persistentLayout ? "Anordnung auf diesem Gerät" : "Anordnung für diese Sitzung"}</span>
      </footer>
      {context && <ArchiveContextMenu x={context.x} y={context.y} label={context.kind === "file" ? "Dateiaktionen" : "Ordneraktionen"} onClose={closeContext}
        items={context.kind === "file" ? [
          ...(onOpenArchive && isSupportedArchive(context.entry) ? [{ id: "open-archive", label: "Mit 7-Zip öffnen", disabled: busyFileId === context.entry.id, action: () => onOpenArchive(context.entry) }] : []),
          { id: "copy", label: "Kopieren", disabled: !canCopyFile(context.entry), action: () => onCopyFile?.(context.entry) },
          { id: "download", label: "Herunterladen", disabled: busyFileId === context.entry.id, action: () => onDownloadFile?.(context.entry) },
          ...(eligible(context.entry) ? [
            { id: "business", label: "Dokumentart und Freigabe …", disabled: selectedFileBusy, action: () => editBusiness(context.entry) },
          ] : [
            { id: "submit", label: "Einreichen bei …", disabled: documentArchiveLevel || !documentTargets.length || busyFileId === context.entry.id, action: () => beginSubmission(context.entry) },
          ]),
          { id: "details", label: "Details", action: () => inspectFile(context.entry, context.trigger) },
          ...(!documentArchiveLevel && context.entry.canRename && !searchingActive ? [{ id: "rename", label: "Anzeigenamen ändern …", action: () => inspectFile(context.entry, context.trigger, true) }] : []),
        ] : context.kind === "folder" ? [
          { id: "open", label: "Öffnen", action: () => (context.entry.virtualDocuments ? onOpenDocuments : context.absolute || searchingActive ? onOpenSearchFolder || onOpenFolder : onOpenFolder)?.(context.entry) },
          { id: "shortcut", label: "Verknüpfung auf dem Desktop erstellen", disabled: documentArchiveLevel || typeof context.entry?.documentArchivePath === "string" || !desktop?.createShortcut, action: () => createShortcut(context.entry, context.absolute) },
        ] : [
          { id: "paste", label: "Einfügen", disabled: !canPasteHere, action: () => onPasteReference?.() },
          { id: "upload", label: "Daten Update", disabled: !canUpload || saving, action: () => showUpload() },
          { id: "folder", label: "Neuer Ordner …", disabled: !canCreate || saving, action: showCreateFolder },
          ...(documentsLevel && myDocuments ? [{ id: "shortcut", label: "Verknüpfung auf dem Desktop erstellen", disabled: documentArchiveLevel || !desktop?.createShortcut, action: () => createShortcut(myDocuments) }] : []),
        ]} />}
      {connectionsOpen && <MemberConnectionsDialog token={token} onClose={() => setConnectionsOpen(false)}
        smbConnections={networkDrives} nextcloudConnections={nextcloudDrives} transferConnections={transferDrives} webdavConnections={webdavDrives} cloudConnections={cloudDrives} usbConnections={usbDrives} localConnections={localDrives} ownerKey={ownerKey} sessionKey={token} onImportLocalFolder={() => { setConnectionsOpen(false); onImportLocalFolder?.(); }} sharedEntries={sharedEntries}
        sharedLoaded={sharedEntriesLoaded}
        connectionsLoading={networkDrivesLoading || nextcloudDrivesLoading || transferDrivesLoading || webdavDrivesLoading || cloudDrivesLoading || localDrivesLoading || usbDrivesLoading}
        connectionsError={[networkDrivesError, nextcloudDrivesError, transferDrivesError, webdavDrivesError, cloudDrivesError, localDrivesError, usbDrivesError].filter(Boolean).join(" ")}
        onOpenSmbConnection={connection => { setConnectionsOpen(false); onOpenNetworkDrive?.(connection); }}
        onOpenNextcloudConnection={connection => { setConnectionsOpen(false); onOpenNextcloudDrive?.(connection); }}
        onOpenTransferConnection={connection => { setConnectionsOpen(false); onOpenTransferDrive?.(connection); }}
        onOpenWebdavConnection={connection => { setConnectionsOpen(false); onOpenWebdavDrive?.(connection); }}
        onOpenUsbConnection={connection => { setConnectionsOpen(false); onOpenUsbDrive?.(connection); }}
        onUsbConnected={connection => { onUsbConnectionsChanged?.(); setConnectionsOpen(false); onOpenUsbDrive?.(connection); }}
        onUsbChanged={() => onUsbConnectionsChanged?.()}
        onOpenCloudConnection={connection => { setConnectionsOpen(false); onOpenCloudDrive?.(connection); }}
        onOpenLocalConnection={connection => { setConnectionsOpen(false); onOpenLocalDrive?.(connection); }}
        onCloudConnected={connection => { onCloudConnectionsChanged?.(); setConnectionsOpen(false); onOpenCloudDrive?.(connection); }}
        onCloudChanged={() => onCloudConnectionsChanged?.()}
        onLocalConnected={connection => { onLocalConnectionsChanged?.(); setConnectionsOpen(false); onOpenLocalDrive?.(connection); }}
        onLocalChanged={() => onLocalConnectionsChanged?.()}
        onOpenBonniShare={folder => { setConnectionsOpen(false); (onOpenSearchFolder || onOpenFolder)?.(folder); }}
        onConnected={connection => { onNetworkConnectionsChanged?.(); setConnectionsOpen(false); onOpenNetworkDrive?.(connection); }}
        onChanged={() => onNetworkConnectionsChanged?.()}
        onNextcloudConnected={connection => { onNextcloudConnectionsChanged?.(); setConnectionsOpen(false); onOpenNextcloudDrive?.(connection); }}
        onNextcloudChanged={() => onNextcloudConnectionsChanged?.()}
        onTransferConnected={connection => { onTransferConnectionsChanged?.(); setConnectionsOpen(false); onOpenTransferDrive?.(connection); }}
        onTransferChanged={() => onTransferConnectionsChanged?.()}
        onWebdavConnected={connection => { onWebdavConnectionsChanged?.(); setConnectionsOpen(false); onOpenWebdavDrive?.(connection); }}
        onWebdavChanged={() => onWebdavConnectionsChanged?.()} />}
    </section>
  );
}
