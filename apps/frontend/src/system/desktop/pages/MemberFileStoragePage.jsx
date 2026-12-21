import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  createPersonalArchiveFolder,
  downloadPersonalArchiveFile,
  fetchPersonalArchive,
  fetchPersonalArchiveFolder,
  renamePersonalArchiveFile,
  searchPersonalArchive,
  uploadPersonalArchiveFile,
} from "../api/archiveApi.js";
import { documentArchiveError, fetchDocumentArchive, getDocumentArchiveUploadStatus, uploadDocumentArchiveFile } from "../api/documentArchiveApi.js";
import { createDocumentArchiveUploadQueue } from "../api/documentArchiveUploadQueue.js";
import { isSupportedArchive } from "../api/archiveToolsApi.js";
import { inspectDocument, recognitionNotice, recognitionSummary } from "../views/file-storage/ArchiveRecognition.jsx";
import DocumentBusinessDialog, { archiveAccess, archiveKinds } from "../views/file-storage/DocumentBusinessDialog.jsx";
import ArchiveToolsDialog from "../views/file-storage/ArchiveToolsDialog.jsx";
import { archiveReferenceError, createFileReference, isArchiveFileId, isArchiveFolderId } from "../api/archiveReferencesApi.js";
import { useMemberDesktop } from "../views/desktop/MemberDesktopContext.jsx";
import MemberFileStorageView from "../views/file-storage/MemberFileStorageView.jsx";
import { MY_DOCUMENTS_LOCATION, combineDocumentListings, documentRoots, visibleArchiveRoots } from "../views/file-storage/memberDocuments.js";
import { openExplorerFolder } from "../views/file-storage/explorerPreferences.js";
import MemberSmbStoragePage from "./MemberSmbStoragePage.jsx";
import MemberNextcloudStoragePage from "./MemberNextcloudStoragePage.jsx";
import MemberTransferStoragePage from "./MemberTransferStoragePage.jsx";
import MemberWebdavStoragePage from "./MemberWebdavStoragePage.jsx";
import MemberUsbStoragePage from "./MemberUsbStoragePage.jsx";
import { createUsbConnectionsApi } from "../api/usbConnectionsApi.js";
import MemberCloudStoragePage from "./MemberCloudStoragePage.jsx";
import MemberLocalFolderStoragePage from "./MemberLocalFolderStoragePage.jsx";
import { createCloudConnectionsApi } from "../api/cloudConnectionsApi.js";
import { createLocalFolderApi } from "../api/localFolderApi.js";
import { createWebdavConnectionsApi } from "../api/webdavConnectionsApi.js";
import { createTransferConnectionsApi } from "../api/transferConnectionsApi.js";
import { createNextcloudConnectionsApi } from "../api/nextcloudConnectionsApi.js";
import { createSmbConnectionsApi } from "../api/smbConnectionsApi.js";

const EMPTY_WORKSPACE = { accountId: "", roots: [], shared: [] };
const ROOT_LOCATION = { folder: null, trail: [] };
const DOCUMENT_ARCHIVE_LOCATION = { documentArchive: true, computer: false, folder: null, trail: [] };
const COMPUTER_LOCATION = { computer: true, folder: null, trail: [] };
const readOnlyFolder = folder => folder ? { ...folder, readOnly: true, permissions: { ...folder.permissions, write: false, deposit: false } } : folder;
const readOnlyFile = file => ({ ...file, canRename: false });
const EMPTY_CONNECTION_SNAPSHOT = Object.freeze({ items: Object.freeze([]), loading: false, error: "" });
function getErrorMessage(error) {
  return error?.data?.message || error?.message || "Die Dateiablage konnte nicht geladen werden.";
}


export default function MemberFileStoragePage(props) {
  const ownerKey = props.ownerKey ?? props.user?.accountId ?? props.user?.id ?? "";
  return <MemberStorageSession key={JSON.stringify([props.token, ownerKey, props.initialLocation?.smbConnectionId || "", props.initialLocation?.smbPath || "", props.initialLocation?.nextcloudConnectionId || "", props.initialLocation?.nextcloudPath || "", props.initialLocation?.transferConnectionId || "", props.initialLocation?.transferPath || "", props.initialLocation?.webdavConnectionId || "", props.initialLocation?.webdavPath || "", props.initialLocation?.cloudConnectionId || "", props.initialLocation?.cloudPath || "", props.initialLocation?.localConnectionId || "", props.initialLocation?.localPath || "", props.initialLocation?.usbConnectionId || "", props.initialLocation?.usbPath || "", Boolean(props.initialLocation?.documentArchive)])} {...props} ownerKey={ownerKey} />;
}

function MemberStorageSession(props) {
  const { initialLocation, onOpenNewWindow, desktopPreferences, token, ownerKey } = props;
  const [remoteLocation, setRemoteLocation] = useState(() => initialLocation?.smbConnectionId
    ? { provider: "smb", connectionId: initialLocation.smbConnectionId, path: initialLocation.smbPath || "" }
    : initialLocation?.nextcloudConnectionId ? { provider: "nextcloud", connectionId: initialLocation.nextcloudConnectionId, path: initialLocation.nextcloudPath || "" }
    : initialLocation?.transferConnectionId ? { provider: "transfer", connectionId: initialLocation.transferConnectionId, path: initialLocation.transferPath || "" }
    : initialLocation?.webdavConnectionId ? { provider: "webdav", connectionId: initialLocation.webdavConnectionId, path: initialLocation.webdavPath || "" }
    : initialLocation?.cloudConnectionId ? { provider: "cloud", connectionId: initialLocation.cloudConnectionId, path: initialLocation.cloudPath || "" }
    : initialLocation?.localConnectionId ? { provider: "local", connectionId: initialLocation.localConnectionId, path: initialLocation.localPath || "" }
    : initialLocation?.usbConnectionId ? { provider: "usb", connectionId: initialLocation.usbConnectionId, path: initialLocation.usbPath || "" } : null);
  const [archiveOverride, setArchiveOverride] = useState(null);
  const [dialogConnections, setDialogConnections] = useState({ smbConnections: [], nextcloudConnections: [], transferConnections: [], webdavConnections: [], cloudConnections: [], localConnections: [], usbConnections: [], sharedEntries: [], sharedLoaded: false });
  const retainDialogConnections = useCallback(next => setDialogConnections(current =>
    current.smbConnections === next.smbConnections && current.nextcloudConnections === next.nextcloudConnections && current.transferConnections === next.transferConnections && current.webdavConnections === next.webdavConnections && current.cloudConnections === next.cloudConnections && current.localConnections === next.localConnections && current.usbConnections === next.usbConnections
      && current.sharedEntries === next.sharedEntries && current.sharedLoaded === next.sharedLoaded ? current : next), []);
  const connectionsChanged = provider => window.dispatchEvent(new window.CustomEvent(`bonni:${provider}-connections-changed`, { detail: { ownerKey } }));
  function openConnection(provider, connection) {
    if (!connection?.id) return;
    const location = { [`${provider}ConnectionId`]: connection.id, [`${provider}Path`]: "" };
    if (desktopPreferences?.folderMode === "new" && onOpenNewWindow) onOpenNewWindow(location);
    else setRemoteLocation({ provider, connectionId: connection.id, path: "" });
  }
  function openBonniShare(folder) {
    if (!folder?.id) return;
    const location = { folder, trail: [folder] };
    if (desktopPreferences?.folderMode === "new" && onOpenNewWindow) onOpenNewWindow(location);
    else { setArchiveOverride(location); setRemoteLocation(null); }
  }
  function openDocumentArchive() {
    if (desktopPreferences?.folderMode === "new" && onOpenNewWindow) onOpenNewWindow({ ...DOCUMENT_ARCHIVE_LOCATION });
    else { setArchiveOverride({ ...DOCUMENT_ARCHIVE_LOCATION }); setRemoteLocation(null); }
  }
  if (remoteLocation) {
    const View = remoteLocation.provider === "smb" ? MemberSmbStoragePage : remoteLocation.provider === "nextcloud" ? MemberNextcloudStoragePage : remoteLocation.provider === "transfer" ? MemberTransferStoragePage : remoteLocation.provider === "webdav" ? MemberWebdavStoragePage : remoteLocation.provider === "cloud" ? MemberCloudStoragePage : remoteLocation.provider === "local" ? MemberLocalFolderStoragePage : MemberUsbStoragePage;
    return <View {...props} connectionId={remoteLocation.connectionId} initialPath={remoteLocation.path}
      dialogConnections={dialogConnections} onOpenBonniShare={openBonniShare}
      onImportLocalFolder={() => { setArchiveOverride({ ...MY_DOCUMENTS_LOCATION, importFiles: true }); setRemoteLocation(null); }}
      onOpenComputer={() => { setArchiveOverride(COMPUTER_LOCATION); setRemoteLocation(null); }}
      onOpenDocumentArchive={openDocumentArchive}
      onOpenConnection={connection => openConnection(remoteLocation.provider, connection)}
      onConnectionsChanged={() => connectionsChanged(remoteLocation.provider)}
      onOpenSmbConnection={connection => openConnection("smb", connection)} onOpenNextcloudConnection={connection => openConnection("nextcloud", connection)}
      onOpenTransferConnection={connection => openConnection("transfer", connection)} onTransferConnectionsChanged={() => connectionsChanged("transfer")}
      onOpenWebdavConnection={connection => openConnection("webdav", connection)} onWebdavConnectionsChanged={() => connectionsChanged("webdav")}
      onOpenCloudConnection={connection => openConnection("cloud", connection)} onCloudConnectionsChanged={() => connectionsChanged("cloud")}
      onOpenLocalConnection={connection => openConnection("local", connection)} onLocalConnectionsChanged={() => connectionsChanged("local")}
      onOpenUsbConnection={connection => openConnection("usb", connection)} onUsbConnectionsChanged={() => connectionsChanged("usb")}
      onSmbConnectionsChanged={() => connectionsChanged("smb")} onNextcloudConnectionsChanged={() => connectionsChanged("nextcloud")} />;
  }
  return <MemberArchiveStoragePage {...props} token={token} initialLocation={archiveOverride || initialLocation}
    onDialogConnectionsLoaded={retainDialogConnections}
    onOpenSmbConnection={connection => openConnection("smb", connection)} onConnectionsChanged={() => connectionsChanged("smb")}
    onOpenNextcloudConnection={connection => openConnection("nextcloud", connection)} onNextcloudConnectionsChanged={() => connectionsChanged("nextcloud")}
    onOpenTransferConnection={connection => openConnection("transfer", connection)} onTransferConnectionsChanged={() => connectionsChanged("transfer")}
    onOpenWebdavConnection={connection => openConnection("webdav", connection)} onWebdavConnectionsChanged={() => connectionsChanged("webdav")}
    onOpenCloudConnection={connection => openConnection("cloud", connection)} onCloudConnectionsChanged={() => connectionsChanged("cloud")}
    onOpenLocalConnection={connection => openConnection("local", connection)} onLocalConnectionsChanged={() => connectionsChanged("local")}
      onOpenUsbConnection={connection => openConnection("usb", connection)} onUsbConnectionsChanged={() => connectionsChanged("usb")} />;
}

/** Each provider loads independently and cancels reads before an owner/session change. */
function useSavedConnections(api, { session, enabled, ownerKey, eventName, unavailable, failure }) {
  const current = useRef(session); current.current = session;
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState({ session: null, items: [], loading: false, error: "" });
  useEffect(() => {
    const changed = event => { if (event.detail?.ownerKey === ownerKey) setRevision(value => value + 1); };
    window.addEventListener(eventName, changed);
    return () => window.removeEventListener(eventName, changed);
  }, [eventName, ownerKey]);
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController(); let active = true;
    setSnapshot({ session, items: [], loading: true, error: "" });
    api.list({ signal: controller.signal }).then(result => {
      if (active && !controller.signal.aborted && current.current === session) setSnapshot({ session, items: result.items,
        loading: false, error: result.capabilities?.available === false ? unavailable : "" });
    }).catch(() => {
      if (active && !controller.signal.aborted && current.current === session) setSnapshot({ session, items: [], loading: false, error: failure });
    });
    return () => { active = false; controller.abort(); };
  }, [api, revision, enabled, session, unavailable, failure]);
  return snapshot.session === session ? snapshot : EMPTY_CONNECTION_SNAPSHOT;
}

function MemberArchiveStoragePage({
  token,
  user,
  shell,
  ownerKey = user?.accountId ?? user?.id,
  windowed = false,
  initialLocation: initialLocationProp,
  onOpenNewWindow,
  onOpenTrash,
  desktopPreferences,
  onDesktopPreferencesChange,
  onOpenFolderOptions,
  onSubmitDocument: submitDocumentProp,
  documentTargets: documentTargetsProp = null,
  onOpenSmbConnection,
  onConnectionsChanged,
  onOpenNextcloudConnection,
  onNextcloudConnectionsChanged,
  onDialogConnectionsLoaded,
  onOpenWebdavConnection,
  onWebdavConnectionsChanged,
  onOpenTransferConnection,
  onTransferConnectionsChanged,
  onOpenCloudConnection, onCloudConnectionsChanged, onOpenLocalConnection, onLocalConnectionsChanged, onOpenUsbConnection, onUsbConnectionsChanged,
}) {
  const desktop = useMemberDesktop();
  const initialLocation = useMemo(() => {
    const location = initialLocationProp?.openConnections && !initialLocationProp.folder && !initialLocationProp.documents && !initialLocationProp.documentArchive
      ? { ...COMPUTER_LOCATION, ...initialLocationProp } : initialLocationProp || (windowed ? COMPUTER_LOCATION : ROOT_LOCATION);
    return { computer: Boolean(location.computer), documents: Boolean(location.documents), documentArchive: Boolean(location.documentArchive), submission: location.submission || null, folder: location.folder || null,
      trail: Array.isArray(location.trail) ? location.trail : [] };
  }, [initialLocationProp, windowed]);
  const session = useMemo(() => ({ token, ownerKey, windowed, initialLocation }), [token, ownerKey, windowed, initialLocation]);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const navigationRef = useRef({ session, entries: [initialLocation], index: 0, request: 0 });
  const treeRef = useRef({ session, loaded: false, pending: false });
  const documentArchiveTreeRef = useRef({ session, loaded: false, pending: false });
  if (navigationRef.current.session !== session) {
    navigationRef.current = { session, entries: [initialLocation], index: 0, request: 0 };
  }
  if (treeRef.current.session !== session) treeRef.current = { session, loaded: false, pending: false };
  if (documentArchiveTreeRef.current.session !== session) documentArchiveTreeRef.current = { session, loaded: false, pending: false };
  const [snapshotSession, setSnapshotSession] = useState(session);
  const [history, setHistory] = useState({ session, index: 0, length: 1 });
  const [workspace, setWorkspace] = useState(EMPTY_WORKSPACE);
  const [documentArchiveRoots, setDocumentArchiveRoots] = useState([]);
  const [documentArchiveTreeLoading, setDocumentArchiveTreeLoading] = useState(false);
  const [listing, setListing] = useState(null);
  const [computerLevel, setComputerLevel] = useState(initialLocation.computer);
  const [documentsLevel, setDocumentsLevel] = useState(initialLocation.documents);
  const [documentArchiveLevel, setDocumentArchiveLevel] = useState(initialLocation.documentArchive);
  const archiveIsReadOnly = () => Boolean(navigationRef.current.entries[navigationRef.current.index]?.documentArchive);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [openedArchive, setOpenedArchive] = useState(null);
  const [businessFile, setBusinessFile] = useState(null);
  const [newDocument, setNewDocument] = useState(null);
  const documentArchiveUploadQueue = useMemo(() => token && ownerKey ? createDocumentArchiveUploadQueue(ownerKey) : null, [ownerKey, token]);
  const documentWriteFolderRef = useRef(null);
  const dragFilesRef = useRef(new Map());
  const uploadedFilesRef = useRef(new Map());
  const submissionOpenedRef = useRef(null);
  const [trail, setTrail] = useState(initialLocation.trail);
  const [loading, setLoading] = useState(!initialLocation.computer);
  const [treeLoading, setTreeLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyFileId, setBusyFileId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState(null);
  const pasteRequestRef = useRef(null);
  const pasteSourceRef = useRef({});
  const archiveUploadRequestRef = useRef(null);
  const archiveChangeSourceRef = useRef({});
  const archiveInvalidationRef = useRef({ session, pending: false });
  if (archiveInvalidationRef.current.session !== session) archiveInvalidationRef.current = { session, pending: false };
  const [archiveInvalidationVersion, setArchiveInvalidationVersion] = useState(0);

  const currentSession = snapshotSession === session;
  const visibleNavigationRequest = navigationRef.current.request;
  const connectionsApi = useMemo(() => createSmbConnectionsApi(token), [token]);
  const nextcloudApi = useMemo(() => createNextcloudConnectionsApi(token), [token]);
  const transferApi = useMemo(() => createTransferConnectionsApi(token), [token]);
  const webdavApi = useMemo(() => createWebdavConnectionsApi(token), [token]);
  const usbApi = useMemo(() => createUsbConnectionsApi(token), [token]);
  const cloudApi = useMemo(() => createCloudConnectionsApi(token), [token]);
  const localApi = useMemo(() => { const api = createLocalFolderApi({ ownerKey, sessionKey: token }); return { async list() { return { items: api.list(), capabilities: { available: true } }; } }; }, [ownerKey, token]);
  const [importFiles, setImportFiles] = useState(initialLocationProp?.importFiles ? 1 : 0);
  const enabledConnections = Boolean(windowed && computerLevel && token && ownerKey);
  const connectionsSnapshot = useSavedConnections(connectionsApi, { session, enabled: enabledConnections, ownerKey,
    eventName: "bonni:smb-connections-changed", unavailable: "Der SMB-Dienst ist derzeit nicht verfügbar.",
    failure: "Gespeicherte Netzwerkverbindungen konnten nicht geladen werden." });
  const nextcloudSnapshot = useSavedConnections(nextcloudApi, { session, enabled: enabledConnections, ownerKey,
    eventName: "bonni:nextcloud-connections-changed", unavailable: "Nextcloud-Verbindungen sind derzeit nicht verfügbar.",
    failure: "Gespeicherte Nextcloud-Verbindungen konnten nicht geladen werden." });
  const transferSnapshot = useSavedConnections(transferApi, { session, enabled: enabledConnections, ownerKey,
    eventName: "bonni:transfer-connections-changed", unavailable: "FTP-/SFTP-Verbindungen sind derzeit nicht verfügbar.",
    failure: "Gespeicherte FTP-/SFTP-Verbindungen konnten nicht geladen werden." });
  const webdavSnapshot = useSavedConnections(webdavApi, { session, enabled: enabledConnections, ownerKey,
    eventName: "bonni:webdav-connections-changed", unavailable: "WebDAV-Verbindungen sind derzeit nicht verfügbar.",
    failure: "Gespeicherte WebDAV-Verbindungen konnten nicht geladen werden." });
  const usbSnapshot = useSavedConnections(usbApi, { session, enabled: enabledConnections, ownerKey,
    eventName: "bonni:usb-connections-changed", unavailable: "Server-USB-Laufwerke sind derzeit nicht verfügbar.",
    failure: "Gespeicherte Server-USB-Laufwerke konnten nicht geladen werden." });
  const cloudSnapshot = useSavedConnections(cloudApi, { session, enabled: enabledConnections, ownerKey,
    eventName: "bonni:cloud-connections-changed", unavailable: "Cloud-Verbindungen sind derzeit nicht verfügbar.",
    failure: "Gespeicherte Cloud-Verbindungen konnten nicht geladen werden." });
  const localSnapshot = useSavedConnections(localApi, { session, enabled: enabledConnections, ownerKey,
    eventName: "bonni:local-connections-changed", unavailable: "Geräteordner sind derzeit nicht verfügbar.",
    failure: "Freigegebene Geräteordner konnten nicht geladen werden." });
  useEffect(() => {
    onDialogConnectionsLoaded?.({ smbConnections: connectionsSnapshot.items, nextcloudConnections: nextcloudSnapshot.items, transferConnections: transferSnapshot.items, webdavConnections: webdavSnapshot.items, cloudConnections: cloudSnapshot.items, localConnections: localSnapshot.items, usbConnections: usbSnapshot.items,
      sharedEntries: currentSession ? workspace.shared : EMPTY_WORKSPACE.shared,
      sharedLoaded: Boolean(currentSession && workspace.accountId) });
  }, [connectionsSnapshot.items, nextcloudSnapshot.items, transferSnapshot.items, webdavSnapshot.items, cloudSnapshot.items, localSnapshot.items, usbSnapshot.items, currentSession, workspace.shared, workspace.accountId, onDialogConnectionsLoaded]);
  const provider = shell?.desktopDocumentProvider;
  const [loadedTargets, setLoadedTargets] = useState([]);
  const [submissionStates, setSubmissionStates] = useState({});
  const [initialSubmission, setInitialSubmission] = useState(null);
  const documentTargets = documentTargetsProp || loadedTargets;
  const submitToTarget = submitDocumentProp || provider?.submitDocument;

  useEffect(() => {
    setLoadedTargets([]);
    setSubmissionStates({});
    if (!provider?.loadTargets || documentTargetsProp) return;
    const controller = new AbortController();
    let active = true;
    const current = () => active && sessionRef.current === session;
    Promise.resolve(provider.loadTargets(controller.signal)).then(async (result) => {
      if (!current()) return;
      setLoadedTargets(Array.isArray(result) ? result : result?.targets || []);
      setSubmissionStates(result?.statesByFileId || {});
      if (typeof provider.loadSubmissionStates === "function" && !result?.unavailableReason) {
        const states = await provider.loadSubmissionStates(controller.signal);
        if (current()) setSubmissionStates(states?.statesByFileId || {});
      }
    }).catch(() => { /* An unavailable destination or status is never shown as connected. */ });
    return () => { active = false; controller.abort(); };
  }, [provider, documentTargetsProp, session]);

  const navigate = useCallback(async (location, { historyIndex, refresh = false } = {}) => {
    if (sessionRef.current !== session) return false;
    if (!token) {
      setError("Für die Dateiablage ist eine aktive Anmeldung erforderlich.");
      setLoading(false);
      return false;
    }
    const navigation = navigationRef.current;
    const request = ++navigation.request;
    const active = () => sessionRef.current === session
      && navigationRef.current === navigation && navigation.request === request;
    setLoading(true);
    setError("");
    setNotice("");
    setNewDocument(null);
    setBusinessFile(null);
    try {
      let archivePath = location.documentArchive ? location.folder?.documentArchivePath ?? "" : null;
      if (location.documentArchive && location.folder && typeof location.folder.documentArchivePath !== "string") {
        throw new Error("Dieser Ordner gehört nicht zur Dokumentenablage.");
      }
      let result;
      if (location.documentArchive) {
        try {
          result = await fetchDocumentArchive(token, archivePath);
        } catch (failure) {
          // A correction in another window may remove the last file from this virtual folder.
          if (!archivePath || failure.status !== 404 || !active()) throw failure;
          location = DOCUMENT_ARCHIVE_LOCATION;
          archivePath = "";
          result = await fetchDocumentArchive(token);
        }
      } else {
        result = location.folder ? await fetchPersonalArchiveFolder(token, location.folder.id) : await fetchPersonalArchive(token);
      }
      if (!active()) return false;
      if (location.documentArchive && !documentArchiveTreeRef.current.loaded) {
        const archiveRoot = archivePath ? await fetchDocumentArchive(token) : result;
        if (!active()) return false;
        documentArchiveTreeRef.current.loaded = true;
        setDocumentArchiveRoots(Array.isArray(archiveRoot?.entries) ? archiveRoot.entries : []);
      } else if (location.documentArchive && !archivePath) {
        setDocumentArchiveRoots(Array.isArray(result?.entries) ? result.entries : []);
      }
      let combined = null;
      if (location.documents && !location.documentArchive) {
        const roots = documentRoots(result);
        if (!roots.length) throw new Error("Meine Dokumente ist für dieses Benutzerkonto nicht verfügbar.");
        const reads = await Promise.allSettled(roots.map(async (root) => ({ root, listing: await fetchPersonalArchiveFolder(token, root.id) })));
        if (!active()) return false;
        const failed = reads.find((read) => read.status === "rejected");
        if (failed) throw failed.reason;
        combined = combineDocumentListings(result, reads.map((read) => read.value));
      }
      if (!active()) return false;
      const folder = location.documentArchive ? archivePath ? result?.folder || location.folder : null : location.folder ? result?.folder || location.folder : null;
      const nextTrail = location.documentArchive
        ? (Array.isArray(result?.trail) ? result.trail : []).filter(entry => typeof entry?.documentArchivePath === "string" && entry.documentArchivePath)
        : folder
        ? location.trail.map((entry, index) => index === location.trail.length - 1 ? folder : entry)
        : [];
      const nextLocation = { computer: Boolean(location.computer), documents: Boolean(location.documents), documentArchive: Boolean(location.documentArchive), folder, trail: nextTrail };
      setComputerLevel(Boolean(location.computer));
      setDocumentsLevel(Boolean(location.documents));
      setDocumentArchiveLevel(Boolean(location.documentArchive));
      if (!location.documentArchive && !location.folder) {
        treeRef.current.loaded = true;
        setWorkspace({ accountId: result?.accountId || "", roots: Array.isArray(result?.roots) ? result.roots : [],
          shared: Array.isArray(result?.shared) ? result.shared : [] });
      }
      documentWriteFolderRef.current = combined?.writeFolder || null;
      if (location.documentArchive) {
        setListing({ folder, entries: Array.isArray(result?.entries) ? result.entries : [], files: Array.isArray(result?.files) ? result.files : [],
          capabilities: { upload: !archivePath && result?.capabilities?.upload === true } });
      } else if (combined) {
        setListing(combined);
      } else if (location.computer) {
        setListing(null);
      } else if (folder) {
        setListing({
          folder,
          entries: Array.isArray(result?.entries) ? result.entries : [],
          files: Array.isArray(result?.files) ? result.files : [],
        });
      } else {
        treeRef.current.loaded = true;
        setWorkspace({
          accountId: result?.accountId || "",
          roots: Array.isArray(result?.roots) ? result.roots : [],
          shared: Array.isArray(result?.shared) ? result.shared : [],
        });
        setListing(null);
      }
      setTrail(nextTrail);
      setSearchQuery("");
      setSearchResults(null);
      const current = navigation.entries[navigation.index];
      if (Number.isInteger(historyIndex)) {
        navigation.index = historyIndex;
        navigation.entries = navigation.entries.map((entry, index) => index === historyIndex ? nextLocation : entry);
      } else if (refresh || (Boolean(current.computer) === Boolean(location.computer) && Boolean(current.documents) === Boolean(location.documents) && Boolean(current.documentArchive) === Boolean(location.documentArchive) && current.folder?.id === folder?.id)) {
        navigation.entries = navigation.entries.map((entry, index) => index === navigation.index ? nextLocation : entry);
      } else {
        navigation.entries = [...navigation.entries.slice(0, navigation.index + 1), nextLocation];
        navigation.index = navigation.entries.length - 1;
      }
      setHistory({ session, index: navigation.index, length: navigation.entries.length });
      return true;
    } catch (loadError) {
      if (active()) setError(getErrorMessage(loadError));
      return false;
    } finally {
      if (active()) setLoading(false);
    }
  }, [session, token]);

  useEffect(() => {
    sessionRef.current = session;
    setSnapshotSession(session);
    setWorkspace(EMPTY_WORKSPACE);
    setDocumentArchiveRoots([]);
    setDocumentArchiveTreeLoading(false);
    setListing(null);
    setComputerLevel(initialLocation.computer);
    setDocumentsLevel(initialLocation.documents);
    setDocumentArchiveLevel(initialLocation.documentArchive);
    setUploadProgress(null);
    setInitialSubmission(null);
    submissionOpenedRef.current = null;
    documentWriteFolderRef.current = null;
    for (const value of dragFilesRef.current.values()) if (value?.url) URL.revokeObjectURL(value.url);
    dragFilesRef.current.clear();
    uploadedFilesRef.current.clear();
    setTrail(initialLocation.trail);
    setSaving(false);
    setBusyFileId("");
    setTreeLoading(false);
    setError("");
    setNotice("");
    setSearchQuery("");
    setSearching(false);
    setSearchResults(null);
    setHistory({ session, index: 0, length: 1 });
    void navigate(initialLocation, { refresh: true });
    return () => {
      pasteRequestRef.current?.abort();
      pasteRequestRef.current = null;
      archiveUploadRequestRef.current?.abort();
      archiveUploadRequestRef.current = null;
      if (navigationRef.current.session === session) navigationRef.current.request++;
      if (sessionRef.current === session) sessionRef.current = null;
      for (const value of dragFilesRef.current.values()) if (value?.url) URL.revokeObjectURL(value.url);
      dragFilesRef.current.clear();
      uploadedFilesRef.current.clear();
    };
  }, [session, navigate, initialLocation, windowed]);

  const openFolder = useCallback((folder, nextTrail) => {
    if (sessionRef.current !== session) return false;
    if (typeof folder?.documentArchivePath === "string") return openExplorerFolder({ documentArchive: true, folder, trail: nextTrail }, desktopPreferences, onOpenNewWindow, navigate);
    if (folder?.virtualDocuments) return openExplorerFolder(MY_DOCUMENTS_LOCATION, desktopPreferences, onOpenNewWindow, navigate);
    if (!folder?.id) return Promise.resolve(false);
    return openExplorerFolder({ folder, trail: nextTrail }, desktopPreferences, onOpenNewWindow, navigate);
  }, [navigate, desktopPreferences?.folderMode, onOpenNewWindow, session]);

  const openRoot = useCallback(() => navigate(archiveIsReadOnly() ? DOCUMENT_ARCHIVE_LOCATION : ROOT_LOCATION), [navigate]);
  const openDocumentArchive = useCallback(() => navigate(DOCUMENT_ARCHIVE_LOCATION), [navigate]);
  const openDocuments = useCallback(() => navigate(MY_DOCUMENTS_LOCATION), [navigate]);
  const openComputer = useCallback(() => navigate(COMPUTER_LOCATION), [navigate]);
  const openDrive = useCallback(() => openExplorerFolder(ROOT_LOCATION, desktopPreferences, onOpenNewWindow, navigate),
    [navigate, desktopPreferences?.folderMode, onOpenNewWindow]);

  const loadTreeChildren = useCallback(async (folder, { signal } = {}) => {
    if (!token || typeof folder?.id !== "string" || signal?.aborted || sessionRef.current !== session) {
      throw new DOMException("Ordneransicht nicht mehr aktiv", "AbortError");
    }
    let result;
    if (typeof folder.documentArchivePath === "string") {
      result = await fetchDocumentArchive(token, folder.documentArchivePath, { signal });
    } else if (folder.virtualDocuments) {
      const roots = documentRoots(workspace);
      const reads = await Promise.all(roots.map(async root => ({ root, listing: await fetchPersonalArchiveFolder(token, root.id, { signal }) })));
      result = combineDocumentListings(workspace, reads);
    } else result = await fetchPersonalArchiveFolder(token, folder.id, { signal });
    if (signal?.aborted || sessionRef.current !== session) {
      throw new DOMException("Ordneransicht nicht mehr aktiv", "AbortError");
    }
    return Array.isArray(result?.entries) ? result.entries : [];
  }, [token, session, workspace]);

  const loadDocumentArchiveTree = useCallback(async () => {
    const tree = documentArchiveTreeRef.current;
    if (sessionRef.current !== session || tree.session !== session || !token || tree.pending) return false;
    if (tree.loaded) return true;
    tree.pending = true;
    const current = () => sessionRef.current === session && documentArchiveTreeRef.current === tree;
    setDocumentArchiveTreeLoading(true);
    try {
      const result = await fetchDocumentArchive(token);
      if (!current()) return false;
      setDocumentArchiveRoots(Array.isArray(result?.entries) ? result.entries : []);
      tree.loaded = true;
      return true;
    } catch (loadError) {
      if (current()) setError(getErrorMessage(loadError));
      return false;
    } finally {
      tree.pending = false;
      if (current()) setDocumentArchiveTreeLoading(false);
    }
  }, [session, token]);

  const loadDriveTree = useCallback(async () => {
    const tree = treeRef.current;
    if (sessionRef.current !== session || tree.session !== session || !token) return false;
    if (tree.loaded) return true;
    if (tree.pending) return false;
    tree.pending = true;
    const navigationRequest = navigationRef.current.request;
    const currentScope = () => sessionRef.current === session && treeRef.current === tree;
    const currentRead = () => currentScope() && navigationRef.current.request === navigationRequest;
    setTreeLoading(true);
    setError("");
    try {
      const result = await fetchPersonalArchive(token);
      if (!currentRead()) return false;
      setWorkspace({ accountId: result?.accountId || "", roots: Array.isArray(result?.roots) ? result.roots : [],
        shared: Array.isArray(result?.shared) ? result.shared : [] });
      tree.loaded = true;
      return true;
    } catch (loadError) {
      if (currentRead()) setError(getErrorMessage(loadError));
      return false;
    } finally {
      tree.pending = false;
      if (currentScope()) setTreeLoading(false);
    }
  }, [session, token]);

  const openTrail = useCallback((index) => {
    if (index < 0) {
      openRoot();
      return;
    }

    const folder = trail[index];
    if (typeof folder?.documentArchivePath === "string") void navigate({ documentArchive: true, folder, trail: trail.slice(0, index + 1) });
    else if (folder?.virtualDocuments) void navigate(MY_DOCUMENTS_LOCATION);
    else if (folder?.id) void navigate({ folder, trail: trail.slice(0, index + 1) });
  }, [navigate, openRoot, trail]);

  const goBack = useCallback(() => {
    if (searchQuery.trim()) {
      setSearchQuery("");
      return;
    }
    const navigation = navigationRef.current;
    if (navigation.session !== session || navigation.index === 0) return;
    const index = navigation.index - 1;
    void navigate(navigation.entries[index], { historyIndex: index });
  }, [navigate, searchQuery, session]);

  const goForward = useCallback(() => {
    const navigation = navigationRef.current;
    if (searchQuery.trim() || navigation.session !== session || navigation.index >= navigation.entries.length - 1) return;
    const index = navigation.index + 1;
    void navigate(navigation.entries[index], { historyIndex: index });
  }, [navigate, searchQuery, session]);

  const refreshAfterWrite = useCallback((folderId, request) => {
    const navigation = navigationRef.current;
    const current = navigation.entries[navigation.index];
    if (sessionRef.current !== session || navigation.session !== session
      || navigation.request !== request || (!current.documents && current.folder?.id !== folderId)) return Promise.resolve(false);
    return navigate(current, { refresh: true });
  }, [navigate, session]);

  const clipboard = desktop?.archiveClipboard;
  const pasteTarget = listing?.folder;
  const canPasteReference = Boolean(currentSession && desktop?.scopeKey === ownerKey && clipboard?.ownerKey === ownerKey
    && isArchiveFileId(clipboard?.sourceFileId) && isArchiveFolderId(pasteTarget?.id) && pasteTarget?.shared === false
    && pasteTarget?.readOnly === false && pasteTarget?.kind !== "DOCUMENTS" && pasteTarget?.permissions?.write === true
    && !pasteTarget?.virtualDocuments && !pasteTarget?.documentArchive && typeof pasteTarget?.documentArchivePath !== "string"
    && !documentArchiveLevel && !computerLevel && !documentsLevel && !searchQuery.trim() && !loading && !saving && !busyFileId && token);

  const copyFile = useCallback(file => {
    if (sessionRef.current !== session || !currentSession || desktop?.scopeKey !== ownerKey || loading || saving || busyFileId) return false;
    if (!desktop?.copyArchiveFile?.(file)) return false;
    setError("");
    setNotice(`Datei „${file.displayName || file.originalName}“ wurde zum Kopieren ausgewählt.`);
    return true;
  }, [busyFileId, currentSession, desktop, loading, ownerKey, saving, session]);

  const pasteReference = useCallback(async () => {
    const navigation = navigationRef.current;
    const location = navigation.entries[navigation.index];
    if (!canPasteReference || sessionRef.current !== session || pasteRequestRef.current || archiveIsReadOnly()
      || navigation.request !== visibleNavigationRequest || location?.folder?.id !== pasteTarget.id || location?.documents || location?.computer) return false;
    const controller = new AbortController();
    pasteRequestRef.current = controller;
    const current = () => sessionRef.current === session && pasteRequestRef.current === controller && !controller.signal.aborted;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await createFileReference(token, { sourceFileId: clipboard.sourceFileId, targetFolderId: pasteTarget.id }, { signal: controller.signal });
      if (!current()) return false;
      window.dispatchEvent(new window.CustomEvent("bonni:archive-workspace-changed", {
        detail: { ownerKey, folderId: pasteTarget.id, source: pasteSourceRef.current },
      }));
      if (await refreshAfterWrite(pasteTarget.id, visibleNavigationRequest)) {
        if (current()) setNotice(`Datei „${clipboard.displayName}“ wurde eingefügt.`);
      }
      return current();
    } catch (pasteError) {
      if (current()) setError(archiveReferenceError(pasteError));
      return false;
    } finally {
      if (pasteRequestRef.current === controller) {
        pasteRequestRef.current = null;
        if (sessionRef.current === session) setSaving(false);
      }
    }
  }, [canPasteReference, clipboard, ownerKey, pasteTarget, refreshAfterWrite, session, token, visibleNavigationRequest]);

  useEffect(() => {
    const changed = event => {
      const navigation = navigationRef.current;
      const location = navigation.entries[navigation.index];
      if (event.detail?.ownerKey !== ownerKey || event.detail?.source === pasteSourceRef.current || sessionRef.current !== session
        || loading || navigation.request !== visibleNavigationRequest || location?.documentArchive || location?.folder?.id !== event.detail?.folderId) return;
      void navigate(location, { refresh: true });
    };
    window.addEventListener("bonni:archive-workspace-changed", changed);
    return () => window.removeEventListener("bonni:archive-workspace-changed", changed);
  }, [loading, navigate, ownerKey, session, visibleNavigationRequest]);

  const documentArchiveCanUpload = Boolean(currentSession && documentArchiveLevel && !listing?.folder
    && listing?.capabilities?.upload === true && !computerLevel && !documentsLevel && !loading && token);

  const refreshDocumentArchiveAfterUpload = useCallback(async request => {
    if (sessionRef.current !== session) return false;
    documentArchiveTreeRef.current.loaded = false;
    const navigation = navigationRef.current;
    const location = navigation.entries[navigation.index];
    if (navigation.request === request && location?.documentArchive) return navigate(location, { refresh: true });
    await loadDocumentArchiveTree();
    return false;
  }, [loadDocumentArchiveTree, navigate, session]);

  const uploadArchiveFiles = useCallback(async uploads => {
    const selected = Array.isArray(uploads) ? uploads.filter(entry => entry?.file && entry?.displayName?.trim()) : [];
    const navigation = navigationRef.current;
    const location = navigation.entries[navigation.index];
    if (!documentArchiveCanUpload || !selected.length || saving || archiveUploadRequestRef.current || sessionRef.current !== session
      || navigation.request !== visibleNavigationRequest || !location?.documentArchive || location.folder?.documentArchivePath) return false;
    const controller = new AbortController();
    archiveUploadRequestRef.current = controller;
    const current = () => sessionRef.current === session && archiveUploadRequestRef.current === controller && !controller.signal.aborted;
    const completedIds = [];
    let queueCleanupFailed = false;
    let uploadedDocument = null;
    const checks = [];
    setNewDocument(null);
    let completedBytes = 0;
    const totalBytes = selected.reduce((total, entry) => total + Number(entry.file.size || 0), 0);
    setSaving(true); setError(""); setNotice("");
    try {
      for (const entry of selected) {
        if (!current()) return false;
        setUploadProgress({ completed: completedIds.length, total: selected.length, completedBytes, totalBytes, name: entry.file.name });
        const status = await getDocumentArchiveUploadStatus(token, entry.id, { signal: controller.signal });
        if (!current()) return false;
        const result = status.uploaded ? status : await uploadDocumentArchiveFile(token,
          { file: entry.file, displayName: entry.displayName.trim(), uploadId: entry.id }, { signal: controller.signal });
        if (!current()) return false;
        if (result.file?.business) {
          const file = { ...result.file, displayName: entry.displayName.trim(),
            originalName: result.file.originalName || entry.file.name, mimeType: entry.file.type, sizeBytes: entry.file.size };
          let check = null;
          if (file.business.revision === 0 && !file.business.stueberl && !file.business.kontor) {
            // Keep the durable upload job until recognition finishes. Resume checks the server receipt first.
            // Another tab may already have submitted the other variant of this photo.
            // In that case the stored original is authoritative for classification.
            const original = status.uploaded && result.file.originalName && result.file.originalName !== entry.file.name
              ? undefined : entry.file;
            check = await inspectDocument({ token, file, original, signal: controller.signal,
              onProgress: () => {
                if (current()) setUploadProgress({ completed: completedIds.length + 1, total: selected.length,
                  completedBytes: completedBytes + entry.file.size, totalBytes, name: entry.file.name, recognitionStarted: Date.now() });
              } });
            if (!current()) return false;
            checks.push(check);
            if (check.outcome === "classified") file.business = check.business;
          }
          if (selected.length === 1 && check?.outcome !== "stale") uploadedDocument = file;
        }
        completedIds.push(entry.id); completedBytes += Number(entry.file.size || 0);
        try { await documentArchiveUploadQueue?.remove([entry.id]); }
        catch { queueCleanupFailed = true; }
        if (!current()) return false;
        setUploadProgress({ completed: completedIds.length, total: selected.length, completedBytes, totalBytes, name: entry.file.name });
      }
      if (await refreshDocumentArchiveAfterUpload(visibleNavigationRequest)) {
        if (current()) setNewDocument(uploadedDocument);
        const countLabel = selected.length === 1 ? "Die Datei wurde" : `${selected.length} Dateien wurden`;
        if (current()) setNotice(countLabel + (checks.length ? " gespeichert." : " gespeichert und automatisch einsortiert.")
          + recognitionSummary(checks)
          + (queueCleanupFailed ? " Der lokale Uploadstand konnte nicht aktualisiert werden. Beim nächsten Fortsetzen prüft Bonni die bereits gespeicherten Dateien erneut." : ""));
      }
      return current();
    } catch (uploadError) {
      if (current()) {
        if (completedIds.length) await refreshDocumentArchiveAfterUpload(visibleNavigationRequest);
        if (current()) setError(`${completedIds.length ? `${completedIds.length} Dateien bereits gespeichert. ` : ""}${documentArchiveError(uploadError)}`);
      }
      return { ok: false, completedIds };
    } finally {
      if (current() && completedIds.length) window.dispatchEvent(new window.CustomEvent("bonni:document-archive-changed", { detail: { ownerKey, source: archiveChangeSourceRef.current } }));
      if (archiveUploadRequestRef.current === controller) {
        archiveUploadRequestRef.current = null;
        if (sessionRef.current === session) { setSaving(false); setUploadProgress(null); }
      }
    }
  }, [documentArchiveCanUpload, documentArchiveUploadQueue, ownerKey, refreshDocumentArchiveAfterUpload, saving, session, token, visibleNavigationRequest]);

  useEffect(() => {
    const changed = event => {
      if (event.detail?.ownerKey !== ownerKey || event.detail?.source === archiveChangeSourceRef.current || sessionRef.current !== session) return;
      documentArchiveTreeRef.current.loaded = false;
      archiveInvalidationRef.current.pending = true;
      setArchiveInvalidationVersion(value => value + 1);
    };
    window.addEventListener("bonni:document-archive-changed", changed);
    return () => window.removeEventListener("bonni:document-archive-changed", changed);
  }, [ownerKey, session]);

  useEffect(() => {
    const invalidation = archiveInvalidationRef.current;
    const navigation = navigationRef.current;
    if (invalidation.session !== session || !invalidation.pending || sessionRef.current !== session || !currentSession
      || loading || saving || documentArchiveTreeLoading || navigation.request !== visibleNavigationRequest) return;
    // Coalesce notifications received during a read; consume before starting the next read.
    invalidation.pending = false;
    documentArchiveTreeRef.current.loaded = false;
    const location = navigation.entries[navigation.index];
    if (location?.documentArchive) void navigate(location, { refresh: true });
    else void loadDocumentArchiveTree();
  }, [archiveInvalidationVersion, currentSession, documentArchiveTreeLoading, loadDocumentArchiveTree, loading, navigate, saving, session, visibleNavigationRequest]);

  const createFolder = useCallback(async (name) => {
    const parent = documentsLevel ? documentWriteFolderRef.current : listing?.folder;
    if (archiveIsReadOnly() || !parent?.id || !name?.trim() || !token || saving || sessionRef.current !== session) return false;
    const request = navigationRef.current.request;

    setSaving(true);
    setError("");
    setNotice("");
    try {
      await createPersonalArchiveFolder(token, {
        parentId: parent.id,
        name: name.trim(),
      });
      if (sessionRef.current !== session) return false;
      if (await refreshAfterWrite(parent.id, request)) setNotice(`Ordner „${name.trim()}“ wurde erstellt.`);
      return true;
    } catch (createError) {
      if (sessionRef.current === session) setError(getErrorMessage(createError));
      return false;
    } finally {
      if (sessionRef.current === session) setSaving(false);
    }
  }, [documentsLevel, listing, refreshAfterWrite, saving, session, token]);

  const uploadFiles = useCallback(async (uploads) => {
    const parent = documentsLevel ? documentWriteFolderRef.current : listing?.folder;
    const selected = Array.isArray(uploads)
      ? uploads.filter((entry) => entry?.file && entry?.displayName?.trim())
      : [];
    if (archiveIsReadOnly() || !parent?.id || !selected.length || !token || saving || sessionRef.current !== session) return false;
    const request = navigationRef.current.request;
    const completedIds = [];

    setSaving(true);
    setError("");
    setNotice("");
    try {
      const totalBytes = selected.reduce((total, entry) => total + Number(entry.file.size || 0), 0);
      let completedBytes = 0;
      setUploadProgress({ completed: 0, total: selected.length, completedBytes, totalBytes, name: selected[0].file.name });
      for (let index = 0; index < selected.length; index++) {
        const entry = selected[index];
        setUploadProgress({ completed: index, total: selected.length, completedBytes, totalBytes, name: entry.file.name });
        if (sessionRef.current !== session) return false;
        const uploadKey = `${parent.id}:${entry.id}`;
        let archiveFile = uploadedFilesRef.current.get(uploadKey);
        if (!archiveFile) {
          const uploaded = await uploadPersonalArchiveFile(token, {
            folderId: parent.id, file: entry.file, displayName: entry.displayName.trim(),
          });
          if (sessionRef.current !== session) return false;
          archiveFile = uploaded?.file || uploaded?.item || uploaded;
          uploadedFilesRef.current.set(uploadKey, archiveFile);
        }
        if (sessionRef.current !== session) return false;

        completedBytes += Number(entry.file.size || 0);
        setUploadProgress({ completed: index + 1, total: selected.length, completedBytes, totalBytes, name: entry.file.name });
        completedIds.push(entry.id);
        uploadedFilesRef.current.delete(uploadKey);
      }
      if (await refreshAfterWrite(parent.id, request)) {
        setNotice(
          selected.length === 1
            ? `Datei „${selected[0].displayName.trim()}“ wurde verschlüsselt gespeichert.`
            : `${selected.length} Dateien wurden gespeichert.`,
        );
      }
      return true;
    } catch (uploadError) {
      if (sessionRef.current === session) {
        await refreshAfterWrite(parent.id, request);
        setError(`${completedIds.length ? `${completedIds.length} Dateien bereits gespeichert. ` : ""}${getErrorMessage(uploadError)}`);
      }
      return { ok: false, completedIds };
    } finally {
      if (sessionRef.current === session) { setSaving(false); setUploadProgress(null); }
    }
  }, [documentsLevel, listing, refreshAfterWrite, saving, session, token]);

  const renameFile = useCallback(async (file, displayName) => {
    const parent = listing?.folder;
    if (archiveIsReadOnly() || !file?.id || !displayName?.trim() || !parent || !token || busyFileId || sessionRef.current !== session) return false;
    const request = navigationRef.current.request;
    setBusyFileId(file.id);
    setError("");
    setNotice("");
    try {
      await renamePersonalArchiveFile(token, file.id, displayName.trim());
      if (sessionRef.current !== session) return false;
      if (await refreshAfterWrite(parent.id, request)) {
        setNotice(`Anzeigename wurde in „${displayName.trim()}“ geändert. Der Speichername bleibt unverändert.`);
      }
      return true;
    } catch (renameError) {
      if (sessionRef.current === session) setError(getErrorMessage(renameError));
      return false;
    } finally {
      if (sessionRef.current === session) setBusyFileId("");
    }
  }, [busyFileId, listing, refreshAfterWrite, session, token]);

  const downloadFile = useCallback(async (file) => {
    if (!file?.id || !token || busyFileId || sessionRef.current !== session) return;
    setBusyFileId(file.id);
    setError("");
    try {
      const blob = await downloadPersonalArchiveFile(token, file.id);
      if (sessionRef.current !== session) return;
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = file.downloadName || file.displayName || file.originalName || "Archivdatei";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (downloadError) {
      if (sessionRef.current === session) setError(getErrorMessage(downloadError));
    } finally {
      if (sessionRef.current === session) setBusyFileId("");
    }
  }, [busyFileId, session, token]);

  const prepareFileDrag = useCallback(async (file) => {
    if (!file?.id || !token || sessionRef.current !== session) return null;
    const known = dragFilesRef.current.get(file.id);
    if (known) return known.promise || known;
    const pending = (async () => {
      try {
        const blob = await downloadPersonalArchiveFile(token, file.id);
        if (sessionRef.current !== session || !(blob instanceof Blob)) return null;
        const entry = { url: URL.createObjectURL(blob), mimeType: blob.type || file.mimeType || "application/octet-stream",
          name: file.downloadName || file.originalName || file.displayName || "Dokument" };
        dragFilesRef.current.set(file.id, entry);
        return entry;
      } catch (error) {
        if (sessionRef.current === session) {
          dragFilesRef.current.delete(file.id);
          setError(getErrorMessage(error));
        }
        return null;
      }
    })();
    dragFilesRef.current.set(file.id, { promise: pending });
    return pending;
  }, [session, token]);

  useEffect(() => {
    if (archiveIsReadOnly()) return undefined;
    const request = initialLocation.submission;
    if (!request?.file?.id || !request.target || submissionOpenedRef.current === request || !documentTargets.length || loading || !currentSession) return;
    let active = true;
    const target = documentTargets.find((entry) => entry.id === request.target);
    if (!target || target.available === false) {
      setError(target?.reason || "Dieses Einreichungsziel ist hier nicht verfügbar.");
      return;
    }
    void prepareFileDrag(request.file).then((authorized) => {
      if (active && sessionRef.current === session && authorized) {
        submissionOpenedRef.current = request;
        setInitialSubmission({ file: request.file, target: request.target });
      }
    });
    return () => { active = false; };
  }, [initialLocation.submission, documentTargets, loading, currentSession, prepareFileDrag, session]);

  const submitDocument = useCallback(async (file, target, payload) => {
    if (archiveIsReadOnly() || !file?.id || !token || busyFileId || sessionRef.current !== session) return false;
    setBusyFileId(file.id);
    setError("");
    setNotice("");
    try {
      if (typeof submitToTarget !== "function") throw new Error("Dieses Einreichungsziel ist hier nicht verfügbar.");
      const result = await submitToTarget(file, target, payload);
      if (!result || result.ok === false) throw new Error("Die Einreichung wurde nicht bestätigt.");
      if (sessionRef.current !== session) return false;
      const receipt = result?.financeReceipt || result?.receipt || result?.data || result;
      setSubmissionStates((states) => ({ ...states, [file.id]: result }));
      if (typeof provider?.loadSubmissionStates === "function") {
        void provider.loadSubmissionStates().then((states) => {
          if (sessionRef.current === session) setSubmissionStates(states?.statesByFileId || {});
        }).catch(() => { /* Keep only the confirmed result, never invent a state. */ });
      }
      setNotice(`Bei ${documentTargets.find((entry) => entry.id === target)?.label || target} eingereicht${(result.statusLabel || receipt?.status) ? ` · Status: ${result.statusLabel || receipt.status}` : ""}.`);
      return result || true;
    } catch (submissionError) {
      if (sessionRef.current === session) setError(getErrorMessage(submissionError));
      return false;
    } finally {
      if (sessionRef.current === session) setBusyFileId("");
    }
  }, [busyFileId, documentTargets, provider, session, submitToTarget, token]);

  useEffect(() => {
    const query = searchQuery.trim();
    if (query.length < 2 || !token || !currentSession) {
      setSearchResults(null);
      setSearching(false);
      return undefined;
    }
    if (documentArchiveLevel) {
      const needle = query.toLocaleLowerCase(desktopPreferences?.locale || "de-DE");
      setSearchResults({
        folders: (listing?.entries || []).filter(folder => String(folder.name || "").toLocaleLowerCase().includes(needle)),
        files: (listing?.files || []).filter(file => String(file.displayName || file.originalName || "").toLocaleLowerCase().includes(needle)),
      });
      setSearching(false);
      return undefined;
    }

    let active = true;
    const timeoutId = window.setTimeout(async () => {
      if (!active || sessionRef.current !== session) return;
      setSearching(true);
      setError("");
      try {
        const result = await searchPersonalArchive(token, query);
        if (!active || sessionRef.current !== session) return;
        setSearchResults({
          folders: Array.isArray(result?.folders) ? result.folders : [],
          files: Array.isArray(result?.files) ? result.files : [],
        });
      } catch (searchError) {
        if (active && sessionRef.current === session) setError(getErrorMessage(searchError));
      } finally {
        if (active && sessionRef.current === session) setSearching(false);
      }
    }, 320);

    return () => {
      active = false;
      window.clearTimeout(timeoutId);
    };
  }, [searchQuery, token, session, currentSession, computerLevel, documentArchiveLevel, listing, desktopPreferences?.locale]);

  const entries = useMemo(
    () => listing?.entries || visibleArchiveRoots(workspace),
    [listing?.entries, workspace],
  );

  const files = useMemo(() => listing?.files || [], [listing?.files]);

  const openNewWindow = useCallback(() => {
    if (typeof onOpenNewWindow !== "function" || sessionRef.current !== session || snapshotSession !== session) return;
    onOpenNewWindow({ computer: computerLevel, documents: documentsLevel, ...(archiveIsReadOnly() ? { documentArchive: true } : {}), folder: documentsLevel ? null : listing?.folder || null, trail: [...trail] });
  }, [computerLevel, documentsLevel, listing?.folder, onOpenNewWindow, session, snapshotSession, trail]);

  const openArchive = file => {
    if (sessionRef.current === session && currentSession && isSupportedArchive(file)) setOpenedArchive(file);
  };
  const archiveStored = async () => {
    if (sessionRef.current !== session) return;
    documentArchiveTreeRef.current.loaded = false;
    const navigation = navigationRef.current;
    const location = navigation.entries[navigation.index];
    window.dispatchEvent(new window.CustomEvent("bonni:document-archive-changed", { detail: { ownerKey, source: archiveChangeSourceRef.current } }));
    if (location?.documentArchive) await navigate(location, { refresh: true });
    else await loadDocumentArchiveTree();
  };
  const businessUpdated = async result => {
    if (sessionRef.current !== session || !currentSession || !businessFile) return;
    setBusinessFile(null);
    setNewDocument(null);
    const navigation = navigationRef.current;
    const location = navigation.entries[navigation.index];
    const moved = !result || result.business.kind !== businessFile.business.kind;
    documentArchiveTreeRef.current.loaded = false;
    window.dispatchEvent(new window.CustomEvent("bonni:document-archive-changed", {
      detail: { ownerKey, source: archiveChangeSourceRef.current },
    }));
    if (!location?.documentArchive) return;
    const next = !moved ? location : result?.documentArchivePath
      ? { ...DOCUMENT_ARCHIVE_LOCATION, folder: { documentArchivePath: result.documentArchivePath } }
      : DOCUMENT_ARCHIVE_LOCATION;
    // Never leave an obsolete grant visible if the subsequent listing request fails.
    setListing(null);
    if (!await navigate(next, { refresh: true }) || sessionRef.current !== session) return;
    if (!result) {
      setError("Die Änderung konnte nicht bestätigt werden. Die Ablage wurde aktualisiert. Bitte prüfe die Datei erneut.");
      return;
    }
    const classification = archiveKinds[result.business.kind] || "Keine Zuordnung";
    setNotice(`${businessFile.displayName || businessFile.originalName} · ${classification} · ${archiveAccess(result.business)}`
      + (result.outcome === "classified" ? " " + recognitionNotice(result) : ""));
  };
  const openArchiveStore = typeof desktop?.onOpenStore === "function" ? desktop.onOpenStore : undefined;

  return <>
    <MemberFileStorageView
      token={token}
      windowed={windowed}
      desktopPreferences={desktopPreferences}
      onDesktopPreferencesChange={onDesktopPreferencesChange}
      onOpenFolderOptions={onOpenFolderOptions}
      initialConnectionsOpen={Boolean(initialLocationProp?.openConnections)}
      networkDrives={connectionsSnapshot.items}
      networkDrivesLoading={connectionsSnapshot.loading}
      networkDrivesError={connectionsSnapshot.error}
      onOpenNetworkDrive={onOpenSmbConnection}
      onNetworkConnectionsChanged={onConnectionsChanged}
      nextcloudDrives={nextcloudSnapshot.items}
      nextcloudDrivesLoading={nextcloudSnapshot.loading}
      nextcloudDrivesError={nextcloudSnapshot.error}
      onOpenNextcloudDrive={onOpenNextcloudConnection}
      onNextcloudConnectionsChanged={onNextcloudConnectionsChanged}
      transferDrives={transferSnapshot.items}
      transferDrivesLoading={transferSnapshot.loading}
      transferDrivesError={transferSnapshot.error}
      onOpenTransferDrive={onOpenTransferConnection}
      onTransferConnectionsChanged={onTransferConnectionsChanged}
      webdavDrives={webdavSnapshot.items}
      webdavDrivesLoading={webdavSnapshot.loading}
      webdavDrivesError={webdavSnapshot.error}
      onOpenWebdavDrive={onOpenWebdavConnection}
      onWebdavConnectionsChanged={onWebdavConnectionsChanged}
      usbDrives={usbSnapshot.items} usbDrivesLoading={usbSnapshot.loading} usbDrivesError={usbSnapshot.error}
      onOpenUsbDrive={onOpenUsbConnection} onUsbConnectionsChanged={onUsbConnectionsChanged}
      cloudDrives={cloudSnapshot.items} cloudDrivesLoading={cloudSnapshot.loading} cloudDrivesError={cloudSnapshot.error}
      onOpenCloudDrive={onOpenCloudConnection} onCloudConnectionsChanged={onCloudConnectionsChanged}
      localDrives={localSnapshot.items} localDrivesLoading={localSnapshot.loading} localDrivesError={localSnapshot.error}
      onOpenLocalDrive={onOpenLocalConnection} onLocalConnectionsChanged={onLocalConnectionsChanged}
      initialUploadOpen={importFiles}
      onImportLocalFolder={async () => { if (await navigate(MY_DOCUMENTS_LOCATION)) setImportFiles(value => value + 1); }}
      computerLevel={!currentSession ? initialLocation.computer : computerLevel}
      documentsLevel={currentSession && documentsLevel}
      documentArchiveLevel={currentSession && documentArchiveLevel}
      documentArchiveCanUpload={documentArchiveCanUpload}
      documentArchiveUploadQueue={documentArchiveUploadQueue}
      documentArchiveEntries={currentSession ? documentArchiveRoots.map(readOnlyFolder) : []}
      documentArchiveTreeLoading={currentSession && documentArchiveTreeLoading}
      uploadProgress={currentSession ? uploadProgress : null}
      entries={currentSession && !computerLevel ? documentArchiveLevel ? entries.map(readOnlyFolder) : entries : []}
      files={currentSession && !computerLevel ? documentArchiveLevel ? files.map(readOnlyFile) : files : []}
      sharedEntries={currentSession && !documentArchiveLevel ? workspace.shared : []}
      sharedEntriesLoaded={Boolean(currentSession && workspace.accountId)}
      rootEntries={currentSession ? visibleArchiveRoots(workspace) : []}
      ownerKey={ownerKey ?? (currentSession ? workspace.accountId : "")}
      currentFolder={currentSession ? documentArchiveLevel ? readOnlyFolder(listing?.folder || null) : listing?.folder || null : null}
      trail={currentSession ? trail : []}
      loading={!currentSession || loading}
      treeLoading={currentSession && treeLoading}
      saving={currentSession && saving}
      busyFileId={currentSession ? busyFileId : ""}
      searchQuery={currentSession ? searchQuery : ""}
      searching={currentSession && searching}
      searchResults={currentSession && searchResults ? documentArchiveLevel ? { ...searchResults, folders: searchResults.folders.map(readOnlyFolder), files: searchResults.files.map(readOnlyFile) } : searchResults : null}
      error={currentSession ? error : ""}
      notice={currentSession ? notice : ""}
      onOpenFolder={(folder) => openFolder(folder, [...(documentsLevel ? [listing.folder] : trail), folder])}
      onOpenSearchFolder={(folder) => openFolder(folder, [folder])}
      onOpenRoot={openRoot}
      onOpenDocuments={openDocuments}
      onOpenDrive={windowed ? openDrive : undefined}
      onOpenComputer={windowed ? openComputer : undefined}
      onOpenDocumentArchive={openDocumentArchive}
      onLoadDocumentArchiveTree={loadDocumentArchiveTree}
      onLoadDriveTree={windowed ? loadDriveTree : undefined}
      onLoadTreeChildren={currentSession ? loadTreeChildren : undefined}
      onOpenNewWindow={currentSession && typeof onOpenNewWindow === "function" ? openNewWindow : undefined}
      onOpenTrash={currentSession ? onOpenTrash : undefined}
      onOpenTrail={openTrail}
      onBack={goBack}
      onForward={goForward}
      canGoBack={currentSession && (Boolean(searchQuery.trim()) || (history.session === session && history.index > 0))}
      canGoForward={currentSession && !searchQuery.trim() && history.session === session && history.index < history.length - 1}
      onCreateFolder={documentArchiveLevel ? undefined : createFolder}
      onUploadFiles={documentArchiveLevel ? documentArchiveCanUpload ? uploadArchiveFiles : undefined : uploadFiles}
      onDownloadFile={downloadFile}
      onOpenArchive={openArchive}
      onEditBusiness={currentSession && documentArchiveLevel ? setBusinessFile : undefined}
      newDocument={currentSession && documentArchiveLevel ? newDocument : null}
      archiveToolsRequested={Boolean(initialLocationProp?.archiveTools)}
      onCopyFile={currentSession && desktop?.scopeKey === ownerKey ? copyFile : undefined}
      onPasteReference={pasteReference}
      canPasteReference={canPasteReference}
      onPrepareFileDrag={prepareFileDrag}
      onSubmitDocument={documentArchiveLevel ? undefined : submitDocument}
      documentTargets={documentArchiveLevel ? [] : documentTargets}
      submissionStates={currentSession ? submissionStates : {}}
      initialSubmission={currentSession && !documentArchiveLevel ? initialSubmission : null}
      onRenameFile={documentArchiveLevel ? undefined : renameFile}
      onSearchQueryChange={setSearchQuery}
    />
    {businessFile && currentSession && documentArchiveLevel && <DocumentBusinessDialog token={token}
      file={businessFile} onClose={() => setBusinessFile(null)} onUpdated={businessUpdated} />}
    {openedArchive && currentSession && <ArchiveToolsDialog key={`${ownerKey}:${token}:${openedArchive.id}`} token={token} ownerKey={ownerKey} file={openedArchive}
      onClose={() => setOpenedArchive(null)} onStored={archiveStored} onOpenStore={openArchiveStore} onDownload={downloadFile} />}
  </>;
}
