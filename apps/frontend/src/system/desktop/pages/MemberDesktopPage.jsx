import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import MemberFileStoragePage from "./MemberFileStoragePage.jsx";
import MemberStoragePreviewPage from "./MemberStoragePreviewPage.jsx";
import MemberDesktopGrid from "../views/file-storage/MemberDesktopGrid.jsx";
import { MemberDesktopContext } from "../views/desktop/MemberDesktopContext.jsx";
import { createDesktopShortcut, desktopOwnerScope, readDesktopShortcuts, removeDesktopShortcut,
  renameDesktopShortcut, saveDesktopShortcuts, shortcutLocation } from "../views/desktop/memberDesktopShortcuts.ts";
import { ARCHIVE_FILE_DRAG_TYPE, DOCUMENT_SUBMISSION_TARGETS, parseArchiveFileDrop } from "../views/desktop/desktopArchiveDrag.ts";
import { archiveClipboardEntry } from "../views/desktop/desktopArchiveClipboard.js";
import { activateDesktopWindow, releaseDesktopWindowActivation, subscribeDesktopWindowActivation } from "../desktopWindowActivation.js";
import { clampWindowRect, defaultWindowRect, moveWindowRect, resizeWindowRect } from "../views/desktop/desktopWindowGeometry.js";
import { readDesktopPreferences, saveDesktopPreferences } from "../views/desktop/desktopPreferences.js";
import { DesktopSettingsHub, DesktopFolderOptions, DesktopDisplaySettings, DesktopLanguageSettings } from "../views/desktop/DesktopSettingsPanels.jsx";
import DesktopClassicIcon from "../views/desktop/DesktopClassicIcon.jsx";
import DesktopStorePanel from "../views/desktop/DesktopStorePanel.jsx";
import { fetchDesktopPrograms, openDesktopArchiveTools, startDesktopProgram } from "../views/desktop/desktopProgramsApi.js";
import "../views/desktop/MemberDesktopPage.css";

function DesktopIcon({ type, shortcut = false }) {
  if (["settings", "display", "language", "folder-options"].includes(type)) {
    return <DesktopClassicIcon type={type === "folder-options" ? "folder" : type} />;
  }
  return <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {type === "computer" ? <>
      <rect x="5" y="6" width="38" height="28" rx="4" />
      <path d="M8 28h32M20 34v7m8-7v7M14 42h20" />
      <path d="m14 18 5 5 13-12" opacity=".4" />
    </> : type === "folder" || type === "documents" ? <>
      <path d="M5 13V9a3 3 0 0 1 3-3h12l5 6h15a3 3 0 0 1 3 3v23a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V13h38" />
      {type === "documents" && <g strokeWidth="1.7"><rect x="30" y="32" width="13" height="12" rx="2" fill="#1c1913" /><path d="M33 32v-4a3.5 3.5 0 0 1 7 0v4M36.5 37v3" /></g>}
    </> : type === "store" ? <><path d="M10 15h28l3 27H7l3-27Z" /><path d="M17 16v-6a7 7 0 0 1 14 0v6" /></>
      : type === "logout" ? <><path d="M21 5H8v38h13M25 14l10 10-10 10M15 24h22" /></>
      : type === "application" ? <>
      <rect x="6" y="6" width="36" height="36" rx="5" /><path d="M6 16h36M13 11h1m5 0h1M14 24h7v10h-7zM28 24h7m-7 6h7" />
    </> : <>
      <path d="M10 13h28M19 8h10l2 5M14 14l2 27h16l2-27M21 19v15m6-15v15" />
    </>}
    {shortcut && <g strokeWidth="1.8"><rect x="2" y="32" width="13" height="13" rx="2" fill="#171612" /><path d="M5 41v-5h7m-3-3 3 3-3 3" /></g>}
  </svg>;
}

function WindowIcon({ type }) {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    {type === "minimize" ? <path d="M4 14h12" />
      : type === "close" ? <path d="m5 5 10 10M15 5 5 15" />
        : type === "restore" ? <><path d="M7 4h9v9" /><rect x="4" y="7" width="9" height="9" rx="1" /></>
          : <rect x="4" y="4" width="12" height="12" rx="1" />}
  </svg>;
}

const EMPTY_WINDOW = { created: false, opened: false, minimized: false, maximized: false };
const WINDOW_TITLES = { computer: "Arbeitsplatz", trash: "Papierkorb", settings: "Einstellungen",
  display: "Darstellung", language: "Sprachoption", "folder-options": "Ordneroptionen", store: "Store" };
const RESIZE_DIRECTIONS = { n: "Größe am oberen Rand ändern", ne: "Größe an der oberen rechten Ecke ändern",
  e: "Größe am rechten Rand ändern", se: "Größe an der unteren rechten Ecke ändern",
  s: "Größe am unteren Rand ändern", sw: "Größe an der unteren linken Ecke ändern",
  w: "Größe am linken Rand ändern", nw: "Größe an der oberen linken Ecke ändern" };

function DesktopSession({ token, user, shell, ownerKey, initialOpen }) {
  const previewAdapter = shell?.memberStoragePreview?.adapter;
  const hasStoragePreview = typeof previewAdapter?.listDrives === "function" && typeof previewAdapter?.listEntries === "function";
  const [windows, setWindows] = useState(() => Object.fromEntries(
    ["trash", "settings", "display", "language", "folder-options", "store"].map((type) => [type, { ...EMPTY_WINDOW, type }])));
  const [activeWindow, setActiveWindow] = useState("");
  const [positions, setPositions] = useState({});
  const [startOpen, setStartOpen] = useState(false);
  const [programsOpen, setProgramsOpen] = useState(false);
  const [taskbarMenu, setTaskbarMenu] = useState(null);
  const [preferences, setPreferences] = useState(() => readDesktopPreferences(ownerKey).preferences);
  const [selectedShortcut, setSelectedShortcut] = useState("");
  const [programs, setPrograms] = useState({ loading: false, items: [], error: "" });
  const [launchingProgram, setLaunchingProgram] = useState("");
  const [programRefresh, setProgramRefresh] = useState(0);
  const [persistentLayout, setPersistentLayout] = useState(false);
  const [shortcutState, setShortcutState] = useState(() => readDesktopShortcuts(ownerKey));
  const [desktopNotice, setDesktopNotice] = useState("");
  const [contextMenu, setContextMenu] = useState(null);
  const [rename, setRename] = useState(null);
  const [documentDropTarget, setDocumentDropTarget] = useState("");
  const [clipboard, setClipboard] = useState(null);
  const [archiveClipboard, setArchiveClipboard] = useState(null);
  const [workspaceRevision, setWorkspaceRevision] = useState({ version: 0, sourceId: "" });
  const [viewerRevision, setViewerRevision] = useState(0);
  const nextWindowRef = useRef(0);
  const activeWindowRef = useRef("");
  const localWindowIdsRef = useRef(new Set());
  const workspaceRef = useRef(null);
  const programTasksRef = useRef(null);
  const programRequestsRef = useRef(new Set());
  const mountedRef = useRef(true);
  const windowRefs = useRef({});
  const shortcutRefs = useRef({});
  const taskRefs = useRef({});
  const dragRef = useRef(null);
  const startRef = useRef(null);
  const startPanelRef = useRef(null);
  const taskbarMenuRef = useRef(null);
  const pendingWindowFocusRef = useRef("");
  const menuRef = useRef(null);
  const renameInputRef = useRef(null);
  const longPressRef = useRef(null);
  const longPressClickRef = useRef(null);
  const initialOpenedRef = useRef(undefined);
  const copyArchiveFile = useCallback(file => {
    const entry = archiveClipboardEntry(file, ownerKey);
    if (!entry) return false;
    setArchiveClipboard(entry);
    return true;
  }, [ownerKey]);
  const applications = useMemo(() => (Array.isArray(shell?.desktopApplications) ? shell.desktopApplications : [])
    .filter((entry) => typeof entry?.id === "string" && typeof entry?.title === "string"
      && entry.available !== false && typeof entry.onOpen === "function"), [shell?.desktopApplications]);

  useEffect(() => {
    mountedRef.current = true;
    const unsubscribe = subscribeDesktopWindowActivation(({ id, zIndex }) => {
      activeWindowRef.current = id;
      setActiveWindow(id);
      if (localWindowIdsRef.current.has(id)) setWindows((current) => current[id]
        ? { ...current, [id]: { ...current[id], zIndex } } : current);
    });
    return () => {
      mountedRef.current = false;
      for (const controller of programRequestsRef.current) controller.abort();
      programRequestsRef.current.clear();
      unsubscribe();
      for (const id of localWindowIdsRef.current) releaseDesktopWindowActivation(id);
    };
  }, []);

  useLayoutEffect(() => {
    const host = shell?.programWindowsHost;
    if (!host?.attachDesktop || !workspaceRef.current || !programTasksRef.current) return undefined;
    return host.attachDesktop(workspaceRef.current, programTasksRef.current);
  }, [shell?.programWindowsHost]);

  useEffect(() => {
    if (!startOpen || !programsOpen || !token) return undefined;
    const controller = new AbortController();
    setPrograms({ loading: true, items: [], error: "" });
    fetchDesktopPrograms(token, { signal: controller.signal }).then((items) => {
      if (!controller.signal.aborted) setPrograms({ loading: false, items, error: "" });
    }).catch(() => {
      if (!controller.signal.aborted) setPrograms({ loading: false, items: [], error: "Persönliche Programme sind derzeit nicht verfügbar." });
    });
    return () => controller.abort();
  }, [token, startOpen, programsOpen, programRefresh]);

  useEffect(() => {
    if (!taskbarMenu) return undefined;
    taskbarMenuRef.current?.querySelector("button")?.focus();
    function dismiss(event) { if (!taskbarMenuRef.current?.contains(event.target)) setTaskbarMenu(null); }
    function escape(event) { if (event.key === "Escape") { setTaskbarMenu(null); startRef.current?.focus(); } }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", escape); };
  }, [taskbarMenu]);

  function applyPreferences(next) {
    const value = typeof next === "function" ? next(preferences) : next;
    const result = saveDesktopPreferences(ownerKey, { ...preferences, ...value });
    setPreferences(result.preferences);
    if (!result.persistent) setDesktopNotice("Die Einstellungen gelten für diese Sitzung.");
    return true;
  }

  function workspaceBounds() {
    const rectangle = workspaceRef.current?.getBoundingClientRect();
    return { width: rectangle?.width || workspaceRef.current?.clientWidth || 1024,
      height: rectangle?.height || workspaceRef.current?.clientHeight || 720 };
  }

  function windowTitle(state) {
    return `${WINDOW_TITLES[state.type] || "Fenster"}${state.number > 1 ? ` ${state.number}` : ""}`;
  }

  async function launchDesktopProgram(program) {
    if (launchingProgram) return;
    setStartOpen(false); setProgramsOpen(false);
    if (program.kind !== "archive-tool" && typeof shell?.onOpenProgram !== "function") {
      setDesktopNotice("Die Programmoberfläche ist derzeit nicht verfügbar.");
      return;
    }
    const controller = new AbortController();
    programRequestsRef.current.add(controller);
    setLaunchingProgram(program.id);
    try {
      if (program.kind === "archive-tool") {
        await openDesktopArchiveTools(token, { signal: controller.signal });
        if (!controller.signal.aborted && mountedRef.current) createComputerWindow({ documentArchive: true, archiveTools: true });
        return;
      }
      const url = await startDesktopProgram(token, program.id, { signal: controller.signal });
      if (controller.signal.aborted || !mountedRef.current) return;
      if (await shell.onOpenProgram(url, { id: program.id, title: program.title }) === false) {
        setDesktopNotice("Die Programmoberfläche ist derzeit nicht verfügbar.");
      }
    } catch (error) {
      if (!controller.signal.aborted && mountedRef.current) setDesktopNotice(error?.message || "Das Programm konnte nicht geöffnet werden.");
    } finally {
      programRequestsRef.current.delete(controller);
      if (mountedRef.current) setLaunchingProgram("");
    }
  }

  function openSettingsSection(section) {
    if (section === "display") openWindow("display");
    else if (section === "language") openWindow("language");
    else if (section === "connections") createComputerWindow({ openConnections: true });
    else {
      const callback = section === "profile" ? shell?.onOpenProfile : shell?.onOpenLanguage;
      if (typeof callback === "function") callback();
      else if (typeof shell?.onOpenMySettings === "function") shell.onOpenMySettings(section);
      else setDesktopNotice("Die persönlichen Einstellungen sind derzeit nicht verfügbar.");
    }
  }

  function cancelLongPress() {
    if (longPressRef.current?.timer) window.clearTimeout(longPressRef.current.timer);
    longPressRef.current = null;
  }

  useEffect(() => () => cancelLongPress(), []);

  useEffect(() => {
    if (!contextMenu) return undefined;
    menuRef.current?.querySelector('[role="menuitem"]')?.focus();
    function dismiss(event) { if (!menuRef.current?.contains(event.target)) setContextMenu(null); }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [contextMenu]);

  useEffect(() => { if (rename) renameInputRef.current?.select(); }, [rename?.id]);

  useEffect(() => {
    if (!desktopNotice) return undefined;
    const timer = window.setTimeout(() => setDesktopNotice(""), 6000);
    return () => window.clearTimeout(timer);
  }, [desktopNotice]);

  useEffect(() => { setClipboard(null); }, [previewAdapter]);

  useEffect(() => {
    clampPositions();
    const name = pendingWindowFocusRef.current;
    if (!name) return;
    const state = windows[name];
    if (state?.opened && !state.minimized) {
      pendingWindowFocusRef.current = "";
      windowRefs.current[name]?.focus();
    }
  }, [windows]);

  useEffect(() => {
    if (typeof ResizeObserver !== "function" || !workspaceRef.current) return;
    const observer = new ResizeObserver(clampPositions);
    observer.observe(workspaceRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!startOpen) return;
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

  function updateWindow(name, patch) {
    setWindows((current) => ({ ...current, [name]: { ...current[name], ...patch } }));
  }

  function activateWindow(name) {
    const zIndex = activateDesktopWindow(name);
    activeWindowRef.current = name;
    updateWindow(name, { zIndex });
    setActiveWindow(name);
  }

  const createComputerWindow = useCallback((initialLocation = null) => {
    const number = ++nextWindowRef.current;
    const name = `computer-${number}`;
    setStartOpen(false);
    setProgramsOpen(false);
    pendingWindowFocusRef.current = name;
    localWindowIdsRef.current.add(name);
    const zIndex = activateDesktopWindow(name);
    setWindows((current) => ({ ...current, [name]: { ...EMPTY_WINDOW, type: "computer", number,
      created: true, opened: true, initialLocation, zIndex } }));
    setPositions((current) => ({ ...current, [name]: defaultWindowRect("computer", number - 1, workspaceBounds()) }));
    activeWindowRef.current = name;
    setActiveWindow(name);
  }, []);

  useEffect(() => {
    if (initialOpen === initialOpenedRef.current) return;
    if (initialOpen === "document-archive") createComputerWindow({ documentArchive: true });
    else if (initialOpen === "documents") createComputerWindow({ documents: true, folder: null, trail: [] });
    initialOpenedRef.current = initialOpen;
  }, [createComputerWindow, initialOpen]);

  const createShortcut = useCallback(({ title, target }) => {
    if (!ownerKey) { setDesktopNotice("Für persönliche Verknüpfungen ist eine Anmeldung erforderlich."); return false; }
    if (target?.kind === "application" && !applications.some((entry) => entry.id === target.applicationId)) {
      setDesktopNotice("Dieses Programm ist derzeit nicht verfügbar."); return false;
    }
    const shortcut = createDesktopShortcut({ title, target });
    if (!shortcut) { setDesktopNotice("Für dieses Ziel kann keine Verknüpfung erstellt werden."); return false; }
    if (shortcutState.shortcuts.length >= 250) { setDesktopNotice("Auf diesem Desktop sind bereits 250 Verknüpfungen vorhanden."); return false; }
    setShortcutState((current) => saveDesktopShortcuts(ownerKey, [...current.shortcuts, shortcut]));
    setDesktopNotice(`Verknüpfung „${shortcut.title}“ wurde auf dem Desktop erstellt.`);
    return true;
  }, [applications, ownerKey, shortcutState.shortcuts.length]);

  function removeShortcut(id) {
    const existing = shortcutState.shortcuts.find((entry) => entry.id === id);
    if (!existing) return false;
    setShortcutState((current) => saveDesktopShortcuts(ownerKey, removeDesktopShortcut(current.shortcuts, id)));
    setContextMenu(null);
    setDesktopNotice(`Verknüpfung „${existing.title}“ wurde gelöscht. Das Ziel bleibt erhalten.`);
    return true;
  }

  function launchApplication(id) {
    const application = applications.find((entry) => entry.id === id);
    setStartOpen(false);
    if (!application) { setDesktopNotice("Dieses Programm ist derzeit nicht verfügbar oder nicht freigeschaltet."); return; }
    try { Promise.resolve(application.onOpen()).catch(() => setDesktopNotice("Das Programm konnte nicht geöffnet werden.")); }
    catch { setDesktopNotice("Das Programm konnte nicht geöffnet werden."); }
  }

  function openShortcut(shortcut) {
    if (shortcut.target.kind === "application") launchApplication(shortcut.target.applicationId);
    else createComputerWindow(shortcutLocation(shortcut.target));
  }

  function dragArchiveOverApplication(event, application) {
    if (!Array.from(event.dataTransfer?.types || []).includes(ARCHIVE_FILE_DRAG_TYPE)) return;
    event.preventDefault(); event.stopPropagation();
    const supported = DOCUMENT_SUBMISSION_TARGETS.has(application?.documentTarget);
    event.dataTransfer.dropEffect = supported ? "copy" : "none";
    setDocumentDropTarget(supported ? application.id : "");
  }

  function dropArchiveOnApplication(event, application) {
    if (!Array.from(event.dataTransfer?.types || []).includes(ARCHIVE_FILE_DRAG_TYPE)) return;
    event.preventDefault(); event.stopPropagation(); setDocumentDropTarget("");
    if (!DOCUMENT_SUBMISSION_TARGETS.has(application?.documentTarget)) {
      setDesktopNotice("Für dieses Programm ist keine Dokumenteneinreichung verfügbar."); return;
    }
    const file = parseArchiveFileDrop(event.dataTransfer.getData(ARCHIVE_FILE_DRAG_TYPE), ownerKey);
    if (!file) { setDesktopNotice("Die Datei konnte dieser Sitzung nicht zugeordnet werden. Bitte erneut aus „Meine Dokumente“ ziehen."); return; }
    setStartOpen(false);
    createComputerWindow({ documents: true, submission: { file, target: application.documentTarget } });
  }

  function leaveApplicationDrop(event) {
    if (!event.currentTarget.contains(event.relatedTarget)) setDocumentDropTarget("");
  }

  function openShortcutMenu(event, shortcut, application = null) {
    event.preventDefault();
    cancelLongPress();
    // The Start menu belongs to the taskbar stacking context. Close it before
    // showing an application menu over the desktop so it cannot cover actions.
    if (application) setStartOpen(false);
    const rect = workspaceRef.current?.getBoundingClientRect();
    const button = event.currentTarget.getBoundingClientRect();
    if (!rect) return;
    const left = event.clientX || button.left + button.width / 2;
    const top = event.clientY || button.top + button.height / 2;
    setContextMenu({ shortcut, application,
      left: Math.max(4, Math.min(rect.width - 232, left - rect.left)),
      top: Math.max(4, Math.min(rect.height - 155, top - rect.top)) });
  }

  function startLongPress(event, shortcut) {
    cancelLongPress();
    if (event.pointerType === "mouse" || event.button !== 0) return;
    const target = event.currentTarget, clientX = event.clientX, clientY = event.clientY;
    const snapshot = { clientX, clientY, currentTarget: target, preventDefault() {} };
    longPressRef.current = { clientX, clientY, timer: window.setTimeout(() => {
      longPressClickRef.current = { id: shortcut.id, until: Date.now() + 1000 };
      openShortcutMenu(snapshot, shortcut);
    }, 600) };
  }

  function shortcutDrop(id, targetId, point) {
    const trash = windows.trash;
    const bounds = trash?.opened && !trash.minimized ? windowRefs.current.trash?.getBoundingClientRect() : null;
    const inTrashWindow = bounds && point.clientX >= bounds.left && point.clientX <= bounds.right
      && point.clientY >= bounds.top && point.clientY <= bounds.bottom;
    return (targetId === "trash" || inTrashWindow) ? removeShortcut(id) : false;
  }

  function openWindow(name) {
    if (name === "computer") { createComputerWindow(); return; }
    if (!WINDOW_TITLES[windows[name]?.type || name]) return;
    setStartOpen(false);
    setProgramsOpen(false);
    setTaskbarMenu(null);
    pendingWindowFocusRef.current = name;
    localWindowIdsRef.current.add(name);
    const zIndex = activateDesktopWindow(name);
    updateWindow(name, { created: true, opened: true, minimized: false, zIndex });
    setPositions((current) => current[name] ? current : { ...current, [name]: defaultWindowRect(name, 0, workspaceBounds()) });
    activeWindowRef.current = name;
    setActiveWindow(name);
  }

  function deactivateWindow(name) {
    releaseDesktopWindowActivation(name);
    return activeWindowRef.current;
  }

  function minimizeWindow(name) {
    if (pendingWindowFocusRef.current === name) pendingWindowFocusRef.current = "";
    updateWindow(name, { minimized: true });
    deactivateWindow(name);
    taskRefs.current[name]?.focus();
  }

  function closeWindow(name) {
    if (pendingWindowFocusRef.current === name) pendingWindowFocusRef.current = "";
    setWindows((current) => {
      if (current[name]?.type === "computer") {
        const next = { ...current }; delete next[name]; return next;
      }
      return { ...current, [name]: { ...current[name], created: false, opened: false, minimized: false } };
    });
    if (windows[name]?.type === "computer") setPositions((current) => { const next = { ...current }; delete next[name]; return next; });
    const other = deactivateWindow(name);
    if (other) windowRefs.current[other]?.focus();
    else shortcutRefs.current[windows[name].type]?.focus();
  }

  function beginWindowDrag(event, name) {
    if (event.button !== 0 || event.isPrimary === false || windows[name].maximized || event.target.closest("button")) return;
    const workspace = workspaceRef.current?.getBoundingClientRect();
    const frame = windowRefs.current[name]?.getBoundingClientRect();
    if (!workspace || !frame) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = { kind: "move", name, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      captureTarget: event.currentTarget,
      rect: { x: frame.left - workspace.left, y: frame.top - workspace.top, width: frame.width, height: frame.height } };
  }

  function clampPositions() {
    const bounds = workspaceBounds();
    setPositions((current) => {
      let next = current;
      for (const [name, position] of Object.entries(current)) {
        const rect = clampWindowRect(position, bounds);
        if (["x", "y", "width", "height"].some((key) => rect[key] !== position[key])) {
          if (next === current) next = { ...current };
          next[name] = rect;
        }
      }
      return next;
    });
  }

  function moveWindow(event) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.startX, deltaY = event.clientY - drag.startY;
    const rect = drag.kind === "resize"
      ? resizeWindowRect(drag.rect, drag.direction, deltaX, deltaY, workspaceBounds())
      : moveWindowRect(drag.rect, deltaX, deltaY, workspaceBounds());
    setPositions((current) => ({ ...current, [drag.name]: rect }));
  }

  function endWindowDrag(event) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    const target = dragRef.current.captureTarget;
    dragRef.current = null;
    if (target?.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId);
  }

  function beginWindowResize(event, name, direction) {
    if (event.button !== 0 || event.isPrimary === false || windows[name].maximized) return;
    event.preventDefault(); event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const rect = positions[name] || defaultWindowRect(windows[name].type, 0, workspaceBounds());
    dragRef.current = { kind: "resize", name, direction, rect, pointerId: event.pointerId,
      captureTarget: event.currentTarget, startX: event.clientX, startY: event.clientY };
  }

  function resizeByKeyboard(event, name, direction) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault(); activateWindow(name);
    const step = event.shiftKey ? 24 : 8;
    const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    setPositions((current) => ({ ...current, [name]: resizeWindowRect(current[name]
      || defaultWindowRect(windows[name].type, 0, workspaceBounds()), direction, dx, dy, workspaceBounds()) }));
  }

  function toggleMaximize(name) {
    activateWindow(name);
    updateWindow(name, { maximized: !windows[name].maximized });
  }

  const shortcuts = [
    { id: "computer", title: "Arbeitsplatz", type: "computer" },
    { id: "trash", title: "Papierkorb", type: "trash" },
    ...shortcutState.shortcuts.map((entry) => ({ ...entry, type: entry.target.kind, personal: true })),
  ];

  function renderWindow(name, contents) {
    const state = windows[name];
    if (!state.created) return null;
    const title = windowTitle(state);
    const rectangle = clampWindowRect(positions[name] || defaultWindowRect(state.type, 0, workspaceBounds()), workspaceBounds());
    return <section key={name}
      className={`member-desktop-window member-desktop-window--${state.type}${state.maximized ? " is-maximized" : ""}${activeWindow === name ? " is-active" : ""}`}
      data-window-id={name}
      role="dialog" aria-modal="false" aria-label={title} tabIndex={-1}
      hidden={!state.opened || state.minimized}
      ref={(element) => { windowRefs.current[name] = element; }}
      style={{ left: rectangle.x, top: rectangle.y, width: rectangle.width, height: rectangle.height, zIndex: state.zIndex || 20 }}
      onPointerDownCapture={() => activateWindow(name)}
      onPointerMove={moveWindow} onPointerUp={endWindowDrag} onPointerCancel={endWindowDrag} onLostPointerCapture={endWindowDrag}>
      <header className="member-desktop-window__titlebar"
        onPointerDown={(event) => beginWindowDrag(event, name)}
        onDoubleClick={(event) => { if (!event.target.closest("button")) toggleMaximize(name); }}>
        <h2 className="member-desktop-window__title"><DesktopIcon type={state.type} />{title}</h2>
        <div className="member-desktop-window__actions">
          <button type="button" aria-label={`${title} minimieren`} title="Minimieren" onClick={() => minimizeWindow(name)}><WindowIcon type="minimize" /></button>
          <button type="button" aria-label={`${title} ${state.maximized ? "wiederherstellen" : "maximieren"}`}
            title={state.maximized ? "Wiederherstellen" : "Maximieren"}
            onClick={() => toggleMaximize(name)}><WindowIcon type={state.maximized ? "restore" : "maximize"} /></button>
          <button type="button" aria-label={`${title} schließen`} title="Schließen" onClick={() => closeWindow(name)}><WindowIcon type="close" /></button>
        </div>
      </header>
      <div className="member-desktop-window__content">{contents}</div>
      {!state.maximized && Object.entries(RESIZE_DIRECTIONS).map(([direction, label]) => <button key={direction}
        type="button" className={`member-desktop-resize member-desktop-resize--${direction}`}
        data-resize-direction={direction} aria-label={`${title}: ${label}`} title={label}
        onPointerDown={(event) => beginWindowResize(event, name, direction)}
        onKeyDown={(event) => resizeByKeyboard(event, name, direction)} />)}
    </section>;
  }

  return <MemberDesktopContext.Provider value={{ createShortcut, scopeKey: ownerKey, archiveClipboard, copyArchiveFile, desktopPreferences: preferences,
    onDesktopPreferencesChange: applyPreferences, onOpenFolderOptions: () => openWindow("folder-options"), onOpenStore: () => openWindow("store") }}>
    <section className={`member-desktop-page${preferences.taskbarLabels ? "" : " member-desktop-page--icon-tasks"}`}
      style={{ "--member-taskbar-height": `${preferences.taskbarHeight}px`, "--member-desktop-icon-size": preferences.iconSize === "medium" ? "36px" : "28px" }}
      aria-label="Dashboard">
    <div className="member-desktop-workspace" ref={workspaceRef}
      onPointerMoveCapture={(event) => {
        const press = longPressRef.current;
        if (press && Math.hypot(event.clientX - press.clientX, event.clientY - press.clientY) > 6) cancelLongPress();
      }} onPointerUpCapture={cancelLongPress} onPointerCancelCapture={cancelLongPress}
      onDragEndCapture={() => setDocumentDropTarget("")}>
      <div className="member-desktop-shortcuts">
        <MemberDesktopGrid ownerKey={ownerKey} folderKey="desktop" onPersistenceChange={setPersistentLayout} ariaLabel="Desktop-Symbole"
          dragFromContent onItemDrop={shortcutDrop}
          items={shortcuts.map((shortcut) => { const { id, title, type, personal } = shortcut;
            const application = shortcut.target?.kind === "application" ? applications.find((entry) => entry.id === shortcut.target.applicationId) : null;
            return { id, title, content:
            <button type="button" className={`member-desktop-shortcut${application?.id === documentDropTarget ? " is-document-drop-target" : ""}${selectedShortcut === id ? " is-selected" : ""}`} aria-label={`${title} öffnen`}
              aria-pressed={selectedShortcut === id}
              ref={(element) => { shortcutRefs.current[id] = element; }}
              onDragOver={shortcut.target?.kind === "application" ? (event) => dragArchiveOverApplication(event, application) : undefined}
              onDragLeave={shortcut.target?.kind === "application" ? leaveApplicationDrop : undefined}
              onDrop={shortcut.target?.kind === "application" ? (event) => dropArchiveOnApplication(event, application) : undefined}
              onContextMenu={personal ? (event) => openShortcutMenu(event, shortcut) : undefined}
              onPointerDown={personal ? (event) => startLongPress(event, shortcut) : undefined}
              onKeyDown={personal ? (event) => {
                if (event.key === "F2") { event.preventDefault(); setRename({ id, title }); }
                else if (event.key === "Delete") { event.preventDefault(); removeShortcut(id); }
                else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                  openShortcutMenu(event, shortcut);
                }
              } : undefined}
              onClick={(event) => {
                const blocked = longPressClickRef.current;
                if (blocked?.id === id && blocked.until > Date.now()) { longPressClickRef.current = null; return; }
                setSelectedShortcut(id);
                if (event.detail === 0 || (preferences.openMode === "single" && event.detail <= 1)) {
                  if (personal) openShortcut(shortcut); else openWindow(id);
                }
              }} onDoubleClick={(event) => {
                if (preferences.openMode !== "double") return;
                event.preventDefault();
                if (personal) openShortcut(shortcut); else openWindow(id);
              }}>
              <DesktopIcon type={type} shortcut={personal} /><span>{title}</span>
            </button>,
          }; })} />
      </div>
      {Object.entries(windows).filter(([, state]) => state.type === "computer").map(([name, state]) => renderWindow(name,
        hasStoragePreview && !state.initialLocation?.documentArchive && !state.initialLocation?.smbConnectionId && !state.initialLocation?.nextcloudConnectionId && !state.initialLocation?.transferConnectionId && !state.initialLocation?.webdavConnectionId && !state.initialLocation?.cloudConnectionId && !state.initialLocation?.localConnectionId && !state.initialLocation?.usbConnectionId ? <MemberStoragePreviewPage adapter={previewAdapter} initialLocation={state.initialLocation}
          windowId={name} sharedClipboard={clipboard} onClipboardChange={setClipboard}
          onOpenDocumentArchive={() => createComputerWindow({ documentArchive: true })}
          workspaceRevision={workspaceRevision} viewerRevision={viewerRevision}
          onWorkspaceChange={() => setWorkspaceRevision((current) => ({ version: current.version + 1, sourceId: name }))}
          onViewerChange={() => { setClipboard(null); setViewerRevision((current) => current + 1); }}
          desktopPreferences={preferences} onDesktopPreferencesChange={applyPreferences}
          onOpenFolderOptions={() => openWindow("folder-options")}
          onOpenNewWindow={createComputerWindow} onOpenTrash={() => openWindow("trash")} />
          : <MemberFileStoragePage token={token} user={user} shell={shell} ownerKey={ownerKey} windowed initialLocation={state.initialLocation}
            desktopPreferences={preferences} onDesktopPreferencesChange={applyPreferences}
            onOpenFolderOptions={() => openWindow("folder-options")}
            onOpenNewWindow={createComputerWindow} onOpenTrash={() => openWindow("trash")} />))}
      {renderWindow("settings", <DesktopSettingsHub onOpenSection={openSettingsSection} iconSize={preferences.iconSize} />)}
      {renderWindow("display", <DesktopDisplaySettings value={preferences} onApply={applyPreferences} onClose={() => closeWindow("display")} />)}
      {renderWindow("language", <DesktopLanguageSettings value={preferences} onApply={applyPreferences} onClose={() => closeWindow("language")} />)}
      {renderWindow("folder-options", <DesktopFolderOptions value={preferences} onApply={applyPreferences} onClose={() => closeWindow("folder-options")} />)}
      {renderWindow("store", <DesktopStorePanel token={token} initialView="catalog"
        onApplicationsChange={() => setProgramRefresh((version) => version + 1)}
        onOpenArchiveTools={() => createComputerWindow({ documentArchive: true, archiveTools: true })}
        onOpenProgram={typeof shell?.onOpenProgram === "function" ? (url, program) => shell.onOpenProgram(url, program) : undefined} />)}
      {renderWindow("trash", <div className="member-desktop-trash-state">
        <DesktopIcon type="trash" />
        <strong>Verknüpfungen entfernen</strong>
        <p>Ziehe eine Desktop-Verknüpfung hierher oder auf das Papierkorb-Symbol. Die Verknüpfung wird gelöscht; ihr Ordner oder Programm bleibt erhalten.</p>
      </div>)}
      {contextMenu && <div className="member-desktop-context-menu" role="menu"
        aria-label={contextMenu.application ? "Programm" : "Verknüpfung"} tabIndex={-1} ref={menuRef}
        style={{ left: contextMenu.left, top: contextMenu.top }} onKeyDown={(event) => {
          const items = [...event.currentTarget.querySelectorAll('[role="menuitem"]')];
          const index = items.indexOf(document.activeElement);
          if (event.key === "Escape") {
            event.preventDefault(); setContextMenu(null); shortcutRefs.current[contextMenu.shortcut?.id]?.focus();
          } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
            event.preventDefault();
            const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
              : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
          } else if (event.key === "Tab") setContextMenu(null);
        }}>
        <button type="button" role="menuitem" onClick={() => {
          if (contextMenu.application) launchApplication(contextMenu.application.id); else openShortcut(contextMenu.shortcut);
          setContextMenu(null);
        }}>Öffnen</button>
        {contextMenu.application ? <button type="button" role="menuitem" onClick={() => {
          createShortcut({ title: contextMenu.application.title, target: { kind: "application", applicationId: contextMenu.application.id } });
          setContextMenu(null);
        }}>Verknüpfung auf dem Desktop erstellen</button> : <>
          <button type="button" role="menuitem" onClick={() => {
            setRename({ id: contextMenu.shortcut.id, title: contextMenu.shortcut.title }); setContextMenu(null);
          }}>Umbenennen …</button>
          <button type="button" role="menuitem" onClick={() => removeShortcut(contextMenu.shortcut.id)}>Verknüpfung löschen</button>
        </>}
      </div>}
    </div>
    <footer className="member-desktop-taskbar" role="toolbar" aria-label="Startleiste" tabIndex={0}
      onContextMenu={(event) => {
        event.preventDefault(); setStartOpen(false); setProgramsOpen(false);
        const rect = event.currentTarget.getBoundingClientRect();
        setTaskbarMenu({ left: Math.max(4, Math.min(Math.max(4, rect.width - 236), event.clientX - rect.left)) });
      }} onKeyDown={(event) => {
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault(); setStartOpen(false); setProgramsOpen(false); setTaskbarMenu({ left: 4 });
        }
      }}>
      <button type="button" className="member-desktop-start" ref={startRef} aria-expanded={startOpen}
        aria-controls="member-desktop-start-menu" onClick={() => {
          setProgramsOpen(false); setTaskbarMenu(null); setStartOpen((current) => !current);
        }}>
        <span aria-hidden="true">▦</span> Start
      </button>
      {startOpen && <nav className="member-desktop-start-menu" id="member-desktop-start-menu" aria-label="Startmenü" ref={startPanelRef}
        onKeyDown={(event) => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const items = [...event.currentTarget.querySelectorAll('button:not(:disabled)')];
          const index = items.indexOf(document.activeElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
          items[next]?.focus();
        }}>
        <div className="member-desktop-start-programs" onMouseEnter={() => setProgramsOpen(true)}>
          <button type="button" aria-haspopup="true" aria-expanded={programsOpen} aria-controls="member-desktop-program-menu"
            onClick={() => setProgramsOpen(true)}
            onKeyDown={(event) => { if (event.key === "ArrowRight") { event.preventDefault(); setProgramsOpen(true); } }}>
            <DesktopIcon type="application" /><span>Programme</span><span className="member-desktop-menu-chevron" aria-hidden="true">›</span>
          </button>
          {programsOpen && <div className="member-desktop-program-menu" id="member-desktop-program-menu" aria-label="Programme">
            {applications.map((application) => <button type="button" key={`app-${application.id}`} onClick={() => launchApplication(application.id)}
              className={application.id === documentDropTarget ? "is-document-drop-target" : undefined}
              onDragOver={(event) => dragArchiveOverApplication(event, application)} onDragLeave={leaveApplicationDrop}
              onDrop={(event) => dropArchiveOnApplication(event, application)}
              onContextMenu={(event) => openShortcutMenu(event, null, application)}><DesktopIcon type="application" /><span>{application.title}</span></button>)}
            {programs.items.map((program) => <button type="button" key={`docker-${program.id}`} disabled={!program.verified || Boolean(launchingProgram) || (program.kind === "archive-tool" ? !program.runtimeReady : typeof shell?.onOpenProgram !== "function")}
              onClick={() => launchDesktopProgram(program)}><DesktopIcon type="application" /><span>{program.title}</span></button>)}
            {programs.loading && <p role="status">Programme werden geladen …</p>}
            {programs.error && <p role="status">{programs.error}</p>}
            {!programs.loading && !programs.error && !applications.length && !programs.items.length && <p>Keine Programme installiert.</p>}
          </div>}
        </div>
        <button type="button" onMouseEnter={() => setProgramsOpen(false)} onClick={() => openWindow("settings")}><DesktopIcon type="settings" />Einstellungen</button>
        <button type="button" onMouseEnter={() => setProgramsOpen(false)} onClick={() => openWindow("store")}><DesktopIcon type="store" />Store</button>
        <hr />
        <button type="button" onMouseEnter={() => setProgramsOpen(false)} disabled={typeof shell?.onLogout !== "function"}
          onClick={() => { setStartOpen(false); setProgramsOpen(false); shell.onLogout(); }}><DesktopIcon type="logout" />Abmelden</button>
      </nav>}
      <div className="member-desktop-task-list" aria-label="Geöffnete Fenster">{Object.entries(windows).filter(([, state]) => state.opened).map(([id, state]) => <button type="button"
        className={`member-desktop-task${activeWindow === id && !state.minimized ? " is-active" : ""}`}
        key={id} ref={(element) => { taskRefs.current[id] = element; }} data-window-task={id}
        aria-pressed={activeWindow === id && !state.minimized}
        aria-label={`${windowTitle(state)} anzeigen`} title={windowTitle(state)} onClick={() => openWindow(id)}>
        <DesktopIcon type={state.type} /><span>{windowTitle(state)}</span>
      </button>)}<div className="member-desktop-program-tasks" ref={programTasksRef} /></div>
      {taskbarMenu && <div className="member-desktop-taskbar-menu" ref={taskbarMenuRef} role="menu" aria-label="Startleiste anpassen"
        style={{ left: taskbarMenu.left }}><button type="button" role="menuitem" onClick={() => openWindow("display")}>
          <DesktopIcon type="settings" />Startleiste anpassen …</button></div>}
    </footer>
    {desktopNotice && <p className="member-desktop-notice" role="status" aria-live="polite">{desktopNotice}</p>}
    {rename && <div className="member-desktop-modal-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) setRename(null); }}>
      <form className="member-desktop-rename" role="dialog" aria-modal="true" aria-label="Verknüpfung umbenennen"
        onSubmit={(event) => {
          event.preventDefault();
          if (!rename.title.trim()) return;
          setShortcutState((current) => saveDesktopShortcuts(ownerKey, renameDesktopShortcut(current.shortcuts, rename.id, rename.title)));
          setDesktopNotice(`Verknüpfung wurde in „${rename.title.trim()}“ umbenannt.`);
          setRename(null); shortcutRefs.current[rename.id]?.focus();
        }} onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); setRename(null); shortcutRefs.current[rename.id]?.focus(); }
          if (event.key === "Tab") {
            const controls = [...event.currentTarget.querySelectorAll("input, button")];
            if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
            else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
          }
        }}>
        <h2>Verknüpfung umbenennen</h2>
        <label>Name der Verknüpfung<input ref={renameInputRef} autoFocus required maxLength={150} value={rename.title}
          onChange={(event) => setRename((current) => ({ ...current, title: event.target.value }))} /></label>
        <div><button type="button" onClick={() => { setRename(null); shortcutRefs.current[rename.id]?.focus(); }}>Abbrechen</button><button type="submit">Speichern</button></div>
      </form>
    </div>}
  </section></MemberDesktopContext.Provider>;
}

export default function MemberDesktopPage({ token, user, shell, initialOpen, ownerKey: ownerKeyProp }) {
  const ownerKey = ownerKeyProp ?? desktopOwnerScope(user?.accountId ?? user?.id,
    shell?.desktopScope?.organizationId ?? user?.organizationId ?? user?.tenantId ?? "");
  return <DesktopSession key={`${ownerKey}:${String(token || "")}`}
    token={token} user={user} shell={shell} ownerKey={ownerKey} initialOpen={initialOpen} />;
}
