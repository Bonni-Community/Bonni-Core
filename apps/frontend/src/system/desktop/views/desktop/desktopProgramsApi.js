import { apiRequest } from "../../../api/apiClient.js";

const BASE = "/api/addons/docker";
const PROGRAM = /^[a-z][a-z0-9-]{0,63}$/;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const VIEWER = /^\/api\/addons\/docker\/viewer\/([A-Za-z0-9][A-Za-z0-9_-]{0,95})$/;
const STATES = new Set(["starting", "running", "ready", "stopping", "stopped", "error", "failed", "pending"]);
const RUNNING = new Set(["running", "ready"]);
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const record = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const text = (value, limit = 300) => typeof value === "string" ? value.trim().slice(0, limit) : "";

export function normalizeDesktopProgramsOverview(value) {
  if (!record(value) || !Array.isArray(value.catalog) || value.catalog.length > 1000
    || !record(value.runtime) || typeof value.runtime.ready !== "boolean") {
    fail("PROGRAM_STATUS_INVALID", "Der Programmstatus konnte nicht gelesen werden.");
  }
  const updatesSupported = value.capabilities?.updatePrograms === true;
  const used = new Set();
  const catalog = value.catalog.map(item => {
    if (!record(item) || !PROGRAM.test(item.id) || used.has(item.id)
      || typeof item.installed !== "boolean" || typeof item.verified !== "boolean"
      || !text(item.name, 120)) fail("PROGRAM_STATUS_INVALID", "Der Programmstatus konnte nicht gelesen werden.");
    used.add(item.id);
    const kind = item.kind ?? "desktop";
    if (!["desktop", "archive-tool"].includes(kind) || kind === "archive-tool" && item.id !== "sevenzip"
      || item.runtimeReady !== undefined && typeof item.runtimeReady !== "boolean") fail("PROGRAM_STATUS_INVALID", "Der Programmstatus konnte nicht gelesen werden.");
    const runtimeReady = kind === "archive-tool" ? item.runtimeReady ?? value.runtime.ready : value.runtime.ready;
    let session = null;
    if (item.session != null) {
      if (!record(item.session) || !SESSION.test(item.session.id) || !STATES.has(item.session.status)
        || typeof item.session.viewerReady !== "boolean"
        || item.session.active != null && typeof item.session.active !== "boolean"
        || item.session.programId != null && item.session.programId !== item.id) {
        fail("PROGRAM_STATUS_INVALID", "Der Programmstatus konnte nicht gelesen werden.");
      }
      // Older add-ons do not expose active state for an errored session. An
      // error must not be interpreted as proof that its container has stopped.
      const active = typeof item.session.active === "boolean" ? item.session.active
        : item.session.status === "stopped" ? false
          : ["starting", "running", "ready", "stopping", "pending"].includes(item.session.status) ? true : null;
      if (RUNNING.has(item.session.status) && active === false) fail("PROGRAM_STATUS_INVALID", "Der Programmstatus konnte nicht gelesen werden.");
      session = { id: item.session.id, status: item.session.status, viewerReady: item.session.viewerReady, active };
    }
    if (updatesSupported && item.installed && (typeof item.updateAvailable !== "boolean"
      || typeof item.canUpdate !== "boolean"
      || item.installedVersion !== null && typeof item.installedVersion !== "string")) {
      fail("PROGRAM_STATUS_INVALID", "Der Aktualisierungsstatus konnte nicht gelesen werden.");
    }
    return { id: item.id, title: text(item.name, 120), name: text(item.name, 120),
      description: text(item.description, 700), version: text(item.version, 100),
      installed: item.installed, verified: item.verified, blockReason: text(item.blockReason), session, kind, runtimeReady,
      installedVersion: updatesSupported && item.installed ? text(item.installedVersion, 100) || null : null,
      updateAvailable: updatesSupported && item.installed && item.updateAvailable === true,
      canUpdate: updatesSupported && item.installed && item.updateAvailable === true
        && item.canUpdate === true && item.verified && runtimeReady
        && (!session || session.active === false)
        && !["starting", "running", "ready", "stopping", "pending"].includes(session?.status),
      updateBlockReason: text(item.updateBlockReason) };
  });
  return { catalog, runtime: { ready: value.runtime.ready,
    gatewayReady: value.runtime.gatewayReady === true, message: text(value.runtime.message) },
    updatesSupported };
}

function safeId(value, session = false) {
  if (typeof value !== "string" || !(session ? SESSION : PROGRAM).test(value)) {
    fail("PROGRAM_ID_INVALID", "Die Programmkennung ist ungültig.");
  }
  return encodeURIComponent(value);
}

export function desktopProgramError(error) {
  if (error?.name === "AbortError") return "";
  if (error?.status === 401 || error?.code === "UNAUTHENTICATED") return "Bitte melde dich erneut an.";
  if (error?.status === 403) return "Du hast keine Freigabe für diese Programmverwaltung.";
  if (error?.status === 404) return "Die Programmverwaltung ist noch nicht eingerichtet.";
  if (error?.code === "PROGRAM_STARTING") return "Das Programm startet noch. Öffne es gleich erneut über Programme.";
  if (error?.code === "PROGRAM_UPDATE_REQUIRED") return "Aktualisiere das Programm zuerst im Store.";
  if (error?.code === "PROGRAM_ACTIVE_SESSION") return "Beende die aktive Programmsitzung zuerst im Store.";
  if (error?.code === "PROGRAM_SESSION_UNKNOWN") return "Der Sitzungsstatus muss zuerst geprüft werden. Aktualisiere die Liste.";
  if (error?.code === "PROGRAM_UPDATE_UNSUPPORTED") return "Softwareaktualisierungen sind hier noch nicht verfügbar.";
  if (error?.code === "PROGRAM_NATIVE_TOOL") return "Öffne 7-Zip über die Dokumentenablage.";
  if (error?.code === "PROGRAM_UPDATE_BLOCKED") return error.message;
  if (["PROGRAM_STATUS_INVALID", "PROGRAM_NOT_AVAILABLE", "PROGRAM_ID_INVALID", "PROGRAM_VIEWER_INVALID"].includes(error?.code)) return error.message;
  return "Die Anfrage konnte nicht abgeschlossen werden. Bitte prüfe den aktuellen Programmstatus.";
}

/** Fixed Core-owned routes only. State-changing Docker requests never fail over. */
export function createDesktopProgramsApi(token, { request = apiRequest } = {}) {
  async function send(path, { method = "GET", body, signal, timeoutMs = 45000 } = {}) {
    if (typeof token !== "string" || !token.trim()) fail("UNAUTHENTICATED", "Bitte melde dich erneut an.");
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException("Zeitüberschreitung", "TimeoutError")), timeoutMs);
    try {
      return await request(path, { token, method, body, signal: controller.signal,
        allowFailover: false, cache: "no-store", credentials: "same-origin",
        ...(method === "GET" ? {} : { headers: { "Idempotency-Key": `desktop-${crypto.randomUUID()}` } }) });
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
  }
  const overview = async ({ signal } = {}) => normalizeDesktopProgramsOverview(await send(`${BASE}/overview`, { signal }));
  async function change(path, options) {
    const result = await send(path, options);
    if (!record(result) || result.ok !== true) fail("PROGRAM_STATUS_INVALID", "Der Programmstatus konnte nicht gelesen werden.");
    return result;
  }
  return {
    overview,
    install(id, { signal } = {}) { return change(`${BASE}/programs/${safeId(id)}/install`, { method: "POST", body: {}, signal, timeoutMs: 660000 }); },
    remove(id, { signal } = {}) { return change(`${BASE}/programs/${safeId(id)}/uninstall`, { method: "POST", body: { keepProfile: true }, signal, timeoutMs: 180000 }); },
    start(id, { signal } = {}) { return change(`${BASE}/programs/${safeId(id)}/start`, { method: "POST", body: {}, signal, timeoutMs: 180000 }); },
    stop(id, { signal } = {}) { return change(`${BASE}/sessions/${safeId(id, true)}/stop`, { method: "POST", body: {}, signal, timeoutMs: 180000 }); },
    async viewer(id, { signal } = {}) {
      const sessionId = safeId(id, true);
      const value = await send(`${BASE}/sessions/${sessionId}/viewer`, { signal });
      if (typeof value?.url !== "string" || !VIEWER.test(value.url) || VIEWER.exec(value.url)[1] !== id) {
        fail("PROGRAM_VIEWER_INVALID", "Der Programmzugang konnte nicht geprüft werden.");
      }
      return value.url;
    },
    async update(id, { signal } = {}) {
      const programId = safeId(id);
      const current = await overview({ signal });
      if (!current.updatesSupported) fail("PROGRAM_UPDATE_UNSUPPORTED", "Softwareaktualisierungen sind hier noch nicht verfügbar.");
      const program = current.catalog.find(item => item.id === id);
      if (!program?.canUpdate) fail("PROGRAM_UPDATE_BLOCKED", program?.updateBlockReason || "Für dieses Programm ist derzeit keine Aktualisierung möglich.");
      return change(`${BASE}/programs/${programId}/update`, { method: "POST", body: {}, signal, timeoutMs: 660000 });
    },
  };
}

export async function fetchDesktopPrograms(token, { signal, request } = {}) {
  const overview = await createDesktopProgramsApi(token, { request }).overview({ signal });
  return overview.catalog.filter(item => item.installed);
}

export async function startDesktopProgram(token, id, { signal, request } = {}) {
  safeId(id);
  const api = createDesktopProgramsApi(token, { request });
  const overview = await api.overview({ signal });
  const program = overview.catalog.find(item => item.id === id);
  if (program?.kind === "archive-tool") fail("PROGRAM_NATIVE_TOOL", "Öffne 7-Zip über die Dokumentenablage.");
  if (!program?.installed || !program.verified || !overview.runtime.ready) {
    fail("PROGRAM_NOT_AVAILABLE", program?.blockReason || "Dieses Programm ist derzeit nicht verfügbar.");
  }
  let session = program.session;
  if (!session || ["stopped", "failed", "error"].includes(session.status)) {
    if (session?.active === true) fail("PROGRAM_ACTIVE_SESSION", "Beende die aktive Programmsitzung zuerst im Store.");
    if (session && session.active !== false) fail("PROGRAM_SESSION_UNKNOWN", "Der Sitzungsstatus muss zuerst geprüft werden. Aktualisiere die Liste.");
    if (program.updateAvailable) fail("PROGRAM_UPDATE_REQUIRED", "Aktualisiere das Programm zuerst im Store.");
    const started = await api.start(id, { signal });
    session = started?.session;
  }
  if (!record(session) || !SESSION.test(session.id) || !RUNNING.has(session.status) || session.viewerReady !== true) {
    fail("PROGRAM_STARTING", "Das Programm startet noch. Öffne es gleich erneut über Programme.");
  }
  if (session.programId != null && session.programId !== id) fail("PROGRAM_VIEWER_INVALID", "Der Programmzugang konnte nicht geprüft werden.");
  return api.viewer(session.id, { signal });
}

/** Native archive tools have no remote viewer URL and never start a noVNC session. */
export async function openDesktopArchiveTools(token, { signal, request } = {}) {
  const overview = await createDesktopProgramsApi(token, { request }).overview({ signal });
  const program = overview.catalog.find(item => item.id === "sevenzip" && item.kind === "archive-tool");
  if (!program?.installed || !program.verified || !program.runtimeReady) fail("PROGRAM_NOT_AVAILABLE", program?.blockReason || "Installiere 7-Zip zuerst für dein Benutzerkonto im Store.");
  if (program.updateAvailable) fail("PROGRAM_UPDATE_REQUIRED", "Aktualisiere das Programm zuerst im Store.");
  return program;
}
