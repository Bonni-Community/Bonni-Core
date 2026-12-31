/** Device handles are never serialized, uploaded or shared between auth sessions. */
const connections = new Map();
let activeOwner = "", activeSession = "", generation = 0;
export const MAX_LOCAL_FILE_BYTES = 25 * 1024 * 1024;
const fail = (code, message, status = 400) => { throw Object.assign(new Error(message), { code, status }); };
const changed = () => globalThis.window?.dispatchEvent(new window.CustomEvent("bonni:local-connections-changed", { detail: { ownerKey: activeOwner } }));
export function clearLocalFolderConnections() { connections.clear(); generation++; activeOwner = ""; activeSession = ""; changed(); }
export function synchronizeLocalFolderSession(ownerKey, sessionKey) {
  if (!ownerKey || !sessionKey) { clearLocalFolderConnections(); return; }
  if (activeOwner !== ownerKey || activeSession !== sessionKey) {
    connections.clear(); generation++; activeOwner = ownerKey; activeSession = sessionKey; changed();
  }
}
const publicConnection = row => ({ id: row.id, name: row.name, kind: row.kind, storage: row.storage, provider: "device", readOnly: row.readOnly, revision: 1, sessionOnly: true });
export function listLocalFolderConnections(ownerKey) { return ownerKey && activeOwner === ownerKey ? [...connections.values()].map(publicConnection) : []; }
export function localFolderSupport() {
  return { available: globalThis.isSecureContext !== false && typeof globalThis.window?.showDirectoryPicker === "function",
    browserFolder: typeof globalThis.navigator?.storage?.getDirectory === "function" };
}
export function localRelativePath(value, { root = true } = {}) {
  if (typeof value !== "string" || new TextEncoder().encode(value).length > 2048 || !root && !value
    || /[\\\u0000-\u001f\u007f]/u.test(value) || value.startsWith("/") || value.endsWith("/")
    || value && value.split("/").some(name => !name || name === "." || name === ".." || new TextEncoder().encode(name).length > 255)) {
    fail("LOCAL_FOLDER_PATH_INVALID", "Der Geräteordner-Pfad ist ungültig.");
  }
  return value;
}
export function localEntryPath(parent, name) {
  localRelativePath(parent);
  if (typeof name !== "string" || !name || name.includes("/")) fail("LOCAL_FOLDER_PATH_INVALID", "Bitte einen gültigen Namen angeben.");
  return localRelativePath(parent ? `${parent}/${name}` : name, { root: false });
}
export function localFolderError(error) {
  if (error?.name === "AbortError") return "";
  if (error?.name === "NotAllowedError" || error?.name === "SecurityError") return "Die Freigabe für diesen Geräteordner fehlt. Wähle ihn erneut aus.";
  if (error?.name === "NotFoundError") return "Die Datei oder der Geräteordner wurde nicht gefunden.";
  if (error?.name === "InvalidModificationError") return "Der Ordner ist nicht leer oder der Zielname ist bereits belegt.";
  if (String(error?.code || "").startsWith("LOCAL_FOLDER_")) return error.message;
  return "Die Aktion im Geräteordner konnte nicht bestätigt werden. Bitte prüfe den aktuellen Inhalt.";
}

export function createLocalFolderApi({ ownerKey, sessionKey }, { picker, browserRoot, writeSupported = typeof globalThis.window?.FileSystemFileHandle?.prototype?.createWritable === "function" } = {}) {
  synchronizeLocalFolderSession(ownerKey, sessionKey);
  const expected = generation;
  function check(signal) {
    if (signal?.aborted) throw signal.reason || new DOMException("Abgebrochen", "AbortError");
    if (!ownerKey || !sessionKey || expected !== generation || activeOwner !== ownerKey || activeSession !== sessionKey) {
      fail("LOCAL_FOLDER_SESSION_CHANGED", "Diese Geräteverbindung gehört nicht mehr zur aktiven Anmeldung.", 401);
    }
  }
  function rowFor(id, signal) { check(signal); const row = connections.get(id); if (!row) fail("LOCAL_FOLDER_NOT_FOUND", "Wähle den Geräteordner erneut aus.", 404); return row; }
  async function permission(row, write, signal) {
    check(signal); if (write && row.readOnly) fail("LOCAL_FOLDER_READ_ONLY", "Dieser Geräteordner ist nur zum Lesen freigegeben.", 403);
    const granted = row.storage === "browser" ? "granted" : typeof row.handle.queryPermission === "function" ? await row.handle.queryPermission({ mode: write ? "readwrite" : "read" }) : "denied";
    check(signal); if (granted !== "granted") fail("LOCAL_FOLDER_PERMISSION_REQUIRED", "Die Gerätefreigabe ist abgelaufen. Wähle den Ordner erneut aus.", 403);
  }
  async function directory(row, path, signal) {
    let handle = row.handle;
    for (const name of localRelativePath(path).split("/").filter(Boolean)) { handle = await handle.getDirectoryHandle(name); check(signal); }
    return handle;
  }
  async function parent(row, path, signal) {
    const parts = localRelativePath(path, { root: false }).split("/"), name = parts.pop();
    return { handle: await directory(row, parts.join("/"), signal), name };
  }
  async function absent(handle, name) {
    try { await handle.getFileHandle(name); fail("LOCAL_FOLDER_TARGET_EXISTS", "Dieser Name ist bereits vorhanden.", 409); }
    catch (error) { if (error?.name === "TypeMismatchError") fail("LOCAL_FOLDER_TARGET_EXISTS", "Dieser Name ist bereits vorhanden.", 409); if (error?.name !== "NotFoundError") throw error; }
  }
  async function write(id, signal, work) {
    const row = rowFor(id, signal), previous = row.queue;
    let release; row.queue = new Promise(resolve => { release = resolve; });
    await previous;
    try { await permission(row, true, signal); const result = await work(row); check(signal); return result; }
    finally { release(); }
  }
  return {
    list() { check(); return listLocalFolderConnections(ownerKey); },
    async select({ kind = "app", name = "", readOnly = false, storage = "device", signal } = {}) {
      check(signal); if (!["app", "icloud"].includes(kind) || !["device", "browser"].includes(storage) || kind === "icloud" && storage === "browser") fail("LOCAL_FOLDER_KIND_INVALID", "Diese Geräteverbindung wird nicht unterstützt.");
      let handle, writable = !readOnly;
      if (storage === "browser") {
        const getRoot = browserRoot || globalThis.navigator?.storage?.getDirectory?.bind(navigator.storage);
        if (!getRoot) fail("LOCAL_FOLDER_UNSUPPORTED", "Dieser Browser stellt keinen eigenen App-Ordner bereit.", 405);
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ownerKey))); check(signal);
        const namespace = [...digest].map(value => value.toString(16).padStart(2,"0")).join("");
        const root = await getRoot(); check(signal); handle = await root.getDirectoryHandle(`bonni-app-${namespace}`, { create: true }); check(signal);
      } else {
      const choose = picker || (localFolderSupport().available ? window.showDirectoryPicker.bind(window) : null);
      if (!choose) fail("LOCAL_FOLDER_UNSUPPORTED", "Dieser Browser bietet keine dauerhaft bedienbare Geräteordner-Freigabe. Nutze den Datei-Upload in Bonni.", 405);
      // The form calls select directly from the user's button event, before any await.
      handle = await choose({ id: `bonni-${kind}-folder`, mode: readOnly ? "read" : "readwrite" }); check(signal);
      if (handle?.kind !== "directory" || typeof handle.entries !== "function" || typeof handle.getDirectoryHandle !== "function" || typeof handle.queryPermission !== "function") {
        fail("LOCAL_FOLDER_UNSUPPORTED", "Der ausgewählte Ordner kann von diesem Browser nicht direkt bedient werden.", 405);
      }
      const read = await handle.queryPermission({ mode: "read" }); check(signal);
      if (read !== "granted") fail("LOCAL_FOLDER_PERMISSION_REQUIRED", "Der Geräteordner wurde nicht zum Lesen freigegeben.", 403);
      writable = !readOnly && await handle.queryPermission({ mode: "readwrite" }) === "granted"; check(signal);
      }
      if (handle?.kind !== "directory" || typeof handle.entries !== "function") fail("LOCAL_FOLDER_UNSUPPORTED", "Dieser Ordner kann hier nicht bedient werden.", 405);
      const row = { id: `local-${crypto.randomUUID()}`, name: (String(name).trim() || (storage === "browser" ? "App-Ordner in diesem Browser" : handle.name) || "Geräteordner").slice(0, 100), kind, storage, canUpload: writeSupported, readOnly: !writable, handle, queue: Promise.resolve() };
      connections.set(row.id, row); changed(); return publicConnection(row);
    },
    async entries(id, path = "", { signal } = {}) {
      const row = rowFor(id, signal); await permission(row, false, signal); const handle = await directory(row, path, signal), entries = [];
      for await (const [name, child] of handle.entries()) {
        check(signal); const entryPath = localEntryPath(path, name);
        if (child.kind === "directory") entries.push({ name, path: entryPath, type: "directory", size: 0, modifiedAt: null });
        else if (child.kind === "file") { const file = await child.getFile(); check(signal); entries.push({ name, path: entryPath, type: "file", size: file.size, modifiedAt: Number.isFinite(file.lastModified) ? new Date(file.lastModified).toISOString() : null }); }
        if (entries.length > 5000) fail("LOCAL_FOLDER_LIMIT", "Dieser Geräteordner enthält zu viele Einträge für diese Ansicht.", 413);
      }
      return { connection: publicConnection(row), path, entries, capabilities: { upload: !row.readOnly && row.canUpload, rename: false, folderDelete: !row.readOnly } };
    },
    async download(id, path, { signal } = {}) {
      const row = rowFor(id, signal); await permission(row, false, signal); const location = await parent(row, path, signal);
      const handle = await location.handle.getFileHandle(location.name); check(signal); const file = await handle.getFile(); check(signal);
      if (file.size > MAX_LOCAL_FILE_BYTES) fail("LOCAL_FOLDER_LIMIT", "Die Datei darf höchstens 25 MiB groß sein.", 413); return file;
    },
    upload(id, path, file, { signal } = {}) {
      if (!file || typeof file.arrayBuffer !== "function" || !Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_LOCAL_FILE_BYTES) fail("LOCAL_FOLDER_LIMIT", "Bitte eine Datei mit höchstens 25 MiB auswählen.", 413);
      return write(id, signal, async row => {
        if (!row.canUpload) fail("LOCAL_FOLDER_UNSUPPORTED", "Dieser Browser unterstützt das Schreiben von Dateien im Geräteordner nicht. Nutze den Bonni-Upload.", 405);
        const location = await parent(row, path, signal); await absent(location.handle, location.name); check(signal);
        const handle = await location.handle.getFileHandle(location.name, { create: true }); check(signal); let stream;
        try { stream = await handle.createWritable(); check(signal); await stream.write(file); check(signal); await stream.close(); check(signal); }
        catch (error) { await stream?.abort?.().catch(() => undefined); throw error; }
        return { ok: true };
      });
    },
    mkdir(id, path, { signal } = {}) { return write(id, signal, async row => { const location = await parent(row, path, signal); await absent(location.handle, location.name); check(signal); await location.handle.getDirectoryHandle(location.name, { create: true }); check(signal); return { ok: true }; }); },
    rename() { fail("LOCAL_FOLDER_RENAME_UNSUPPORTED", "Umbenennen ist für Geräteordner in dieser Browser-Anbindung noch nicht verfügbar.", 405); },
    remove(id, path, kind, { signal } = {}) {
      if (!["file", "directory"].includes(kind)) fail("LOCAL_FOLDER_PATH_INVALID", "Die Art des Eintrags ist ungültig.");
      return write(id, signal, async row => { const location = await parent(row, path, signal);
        await (kind === "file" ? location.handle.getFileHandle(location.name) : location.handle.getDirectoryHandle(location.name)); check(signal);
        await location.handle.removeEntry(location.name, { recursive: false }); check(signal); return { ok: true };
      });
    },
    disconnect(id) { rowFor(id); connections.delete(id); changed(); return { ok: true }; },
  };
}
