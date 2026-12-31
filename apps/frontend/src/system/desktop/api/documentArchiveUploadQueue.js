/** Temporary, account-scoped browser copies of unfinished document uploads. No credentials. */
const DATABASE = "bonni-document-upload-queue-v1";
const STORE = "uploads";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const CONTROL = /[\u0000-\u001f\u007f]/u;
export const DOCUMENT_ARCHIVE_UPLOAD_QUEUE_LIMITS = Object.freeze({ maxEntries: 100, maxBytes: 100 * 1024 * 1024, ttlMs: 7 * 24 * 60 * 60 * 1000 });
const MESSAGES = Object.freeze({
  DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE: "Auf diesem Gerät können offene Uploadaufträge nicht gespeichert werden. Bitte lasse die Seite bis zum Abschluss geöffnet.",
  DOCUMENT_UPLOAD_QUEUE_FULL: "Der Zwischenspeicher für offene Uploads ist voll. Bitte lade zuerst die wartenden Dateien hoch oder entferne sie aus der Auswahl.",
  DOCUMENT_UPLOAD_QUEUE_CORRUPT: "Ein gespeicherter Uploadauftrag konnte nicht gelesen werden. Bitte verwirf die wartenden Uploads und wähle die Dateien erneut aus.",
  DOCUMENT_UPLOAD_QUEUE_INVALID_INPUT: "Diese Dateiauswahl kann nicht als Uploadauftrag gespeichert werden.",
  DOCUMENT_UPLOAD_QUEUE_STALE: "Die Anmeldung hat sich geändert. Bitte öffne die Dokumentenablage erneut.",
  DOCUMENT_UPLOAD_QUEUE_FAILED: "Der offene Uploadauftrag konnte auf diesem Gerät nicht gespeichert werden. Bitte lasse die Seite bis zum Abschluss geöffnet.",
});

let generation = 0;
let clearBarrier = Promise.resolve();
const activeTransactions = new Set();
const knownDatabases = [];
let controlChannel;

function revokeWriters() {
  generation++;
  for (const { tx, clearing } of activeTransactions) if (!clearing) { try { tx.abort(); } catch {} }
}
function queueControlChannel() {
  if (controlChannel || typeof window === "undefined" || typeof window.BroadcastChannel !== "function") return controlChannel;
  try {
    controlChannel = new window.BroadcastChannel("bonni-document-upload-queue-control-v1");
    controlChannel.onmessage = event => { if (event.data?.type === "clear") revokeWriters(); };
  } catch { /* IndexedDB remains usable when cross-tab channels are unavailable. */ }
  return controlChannel;
}

export function documentArchiveUploadQueueError(error) {
  return MESSAGES[error?.code] || MESSAGES.DOCUMENT_UPLOAD_QUEUE_FAILED;
}
function failure(code) { return Object.assign(new Error(documentArchiveUploadQueueError({ code })), { code }); }
function sanitized(error, fallback = "DOCUMENT_UPLOAD_QUEUE_FAILED") {
  if (Object.hasOwn(MESSAGES, error?.code)) return failure(error.code);
  if (error?.name === "QuotaExceededError") return failure("DOCUMENT_UPLOAD_QUEUE_FULL");
  if (["SecurityError", "InvalidStateError", "NotSupportedError", "VersionError"].includes(error?.name)) return failure("DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE");
  return failure(fallback);
}
function current(expected) {
  if (expected !== generation) throw failure("DOCUMENT_UPLOAD_QUEUE_STALE");
}
function owner(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 2048 || CONTROL.test(value)) throw failure("DOCUMENT_UPLOAD_QUEUE_INVALID_INPUT");
  return value;
}
function ids(value) {
  if (!Array.isArray(value) || value.length > DOCUMENT_ARCHIVE_UPLOAD_QUEUE_LIMITS.maxEntries || value.some(id => typeof id !== "string" || !UUID.test(id))) throw failure("DOCUMENT_UPLOAD_QUEUE_INVALID_INPUT");
  return [...new Set(value)];
}
const key = (scope, id) => JSON.stringify([scope, id]);
const text = (value, limit) => typeof value === "string" && Boolean(value.trim()) && value.length <= limit && !CONTROL.test(value);
function remember(config) {
  if (!knownDatabases.some(value => value.indexedDB === config.indexedDB && value.databaseName === config.databaseName)) knownDatabases.push(config);
}
function openDatabase(config) {
  return new Promise((resolve, reject) => {
    if (!config.indexedDB || typeof config.indexedDB.open !== "function") return reject(failure("DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE"));
    let request, settled = false;
    const timer = setTimeout(() => finish(failure("DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE")), config.openTimeoutMs);
    function finish(error, database) {
      if (settled) { database?.close(); return; }
      settled = true; clearTimeout(timer);
      if (error) reject(sanitized(error)); else resolve(database);
    }
    try { request = config.indexedDB.open(config.databaseName, 1); }
    catch (error) { finish(sanitized(error, "DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE")); return; }
    request.onupgradeneeded = () => {
      if (settled) { request.transaction?.abort(); return; }
      const store = request.result.createObjectStore(STORE, { keyPath: "key" });
      store.createIndex("owner", "owner");
    };
    request.onblocked = () => finish(failure("DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE"));
    request.onerror = () => finish(sanitized(request.error, "DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE"));
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      if (!database.objectStoreNames.contains(STORE)) { database.close(); finish(failure("DOCUMENT_UPLOAD_QUEUE_UNAVAILABLE")); return; }
      finish(null, database);
    };
  });
}
async function transaction(config, expected, run, clearing = false) {
  if (!clearing) { await clearBarrier; current(expected); }
  const database = await openDatabase(config);
  try {
    if (!clearing) current(expected);
    return await new Promise((resolve, reject) => {
      let tx, result, reason;
      try { tx = database.transaction(STORE, "readwrite", { durability: "strict" }); }
      catch (error) {
        if (!(error instanceof TypeError) && error?.name !== "TypeError") { reject(sanitized(error)); return; }
        try { tx = database.transaction(STORE, "readwrite"); }
        catch (fallbackError) { reject(sanitized(fallbackError)); return; }
      }
      const active = { tx, clearing };
      activeTransactions.add(active);
      const finish = error => {
        activeTransactions.delete(active);
        if (error) reject(sanitized(error));
        else if (!clearing && expected !== generation) reject(failure("DOCUMENT_UPLOAD_QUEUE_STALE"));
        else resolve(result);
      };
      tx.oncomplete = () => finish();
      tx.onabort = () => finish(reason || (expected !== generation && !clearing ? failure("DOCUMENT_UPLOAD_QUEUE_STALE") : tx.error));
      tx.onerror = () => {}; // onabort is the single failure acknowledgement.
      const abort = error => { reason = sanitized(error); try { tx.abort(); } catch { finish(reason); } };
      try { run(tx.objectStore(STORE), value => { result = value; }, abort); }
      catch (error) { abort(error); }
    });
  } catch (error) { throw sanitized(error); }
  finally { database.close(); }
}
function configFor(options) {
  let browserStore;
  try { browserStore = globalThis.indexedDB; } catch { /* Some browser policies reject even the property access. */ }
  const config = {
    indexedDB: Object.hasOwn(options, "indexedDB") ? options.indexedDB : browserStore,
    databaseName: options.databaseName || DATABASE,
    now: options.now || Date.now,
    openTimeoutMs: options.openTimeoutMs ?? 5000,
    maxEntries: options.maxEntries ?? DOCUMENT_ARCHIVE_UPLOAD_QUEUE_LIMITS.maxEntries,
    maxBytes: options.maxBytes ?? DOCUMENT_ARCHIVE_UPLOAD_QUEUE_LIMITS.maxBytes,
    ttlMs: options.ttlMs ?? DOCUMENT_ARCHIVE_UPLOAD_QUEUE_LIMITS.ttlMs,
  };
  if (!text(config.databaseName, 100) || typeof config.now !== "function"
    || [config.openTimeoutMs, config.maxEntries, config.maxBytes, config.ttlMs].some(value => !Number.isSafeInteger(value) || value < 1)
    || config.maxEntries > DOCUMENT_ARCHIVE_UPLOAD_QUEUE_LIMITS.maxEntries || config.maxBytes > DOCUMENT_ARCHIVE_UPLOAD_QUEUE_LIMITS.maxBytes
    || config.ttlMs > DOCUMENT_ARCHIVE_UPLOAD_QUEUE_LIMITS.ttlMs) throw failure("DOCUMENT_UPLOAD_QUEUE_INVALID_INPUT");
  return config;
}
function rowFor(scope, entry, now) {
  const file = entry?.file;
  if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !UUID.test(entry.id)
    || !(file instanceof Blob) || !Number.isSafeInteger(file.size) || file.size < 1
    || !text(file.name, 255) || !text(entry.displayName, 180) || typeof file.type !== "string" || file.type.length > 150 || CONTROL.test(file.type)
    || !Number.isSafeInteger(file.lastModified) || file.lastModified < 0) throw failure("DOCUMENT_UPLOAD_QUEUE_INVALID_INPUT");
  return { version: 1, key: key(scope, entry.id), owner: scope, id: entry.id, blob: file.slice(0, file.size, file.type),
    name: file.name, size: file.size, type: file.type, lastModified: file.lastModified, displayName: entry.displayName.trim(), createdAt: now };
}
function validRow(row, scope) {
  if (!row || row.version !== 1 || row.owner !== scope || typeof row.id !== "string" || !UUID.test(row.id) || row.key !== key(scope, row.id)
    || !(row.blob instanceof Blob) || !Number.isSafeInteger(row.size) || row.size < 1 || row.blob.size !== row.size
    || !text(row.name, 255) || !text(row.displayName, 180) || typeof row.type !== "string" || row.type.length > 150 || CONTROL.test(row.type)
    || !Number.isSafeInteger(row.lastModified) || row.lastModified < 0 || !Number.isSafeInteger(row.createdAt) || row.createdAt < 0) {
    throw failure("DOCUMENT_UPLOAD_QUEUE_CORRUPT");
  }
  return row;
}
function ownRows(store, scope, config, done, abort) {
  let request;
  try { request = store.index("owner").getAll(scope, config.maxEntries + 1); }
  catch (error) { abort(error); return; }
  request.onsuccess = () => {
    try {
      const now = config.now();
      if (!Number.isSafeInteger(now) || now < 0) throw failure("DOCUMENT_UPLOAD_QUEUE_FAILED");
      const rows = [];
      for (const raw of request.result) {
        const row = validRow(raw, scope);
        if (row.createdAt > now || now - row.createdAt >= config.ttlMs) store.delete(row.key);
        else rows.push(row);
      }
      if (rows.length > config.maxEntries || rows.reduce((total, row) => total + row.size, 0) > config.maxBytes) throw failure("DOCUMENT_UPLOAD_QUEUE_FULL");
      done(rows, now);
    } catch (error) { abort(error); }
  };
}

export function createDocumentArchiveUploadQueue(ownerKey, options = {}) {
  const scope = owner(ownerKey), config = configFor(options), expected = generation;
  remember(config);
  queueControlChannel();
  let pending = Promise.resolve();
  const ordered = run => { const result = pending.catch(() => undefined).then(run); pending = result.catch(() => undefined); return result; };
  return {
    async list() {
      return ordered(() => transaction(config, expected, (store, done, abort) => ownRows(store, scope, config, rows => {
        try {
          done(rows.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map(row => ({
            id: row.id, displayName: row.displayName, createdAt: row.createdAt,
            file: new File([row.blob], row.name, { type: row.type, lastModified: row.lastModified }),
          })));
        } catch (error) { abort(error); }
      }, abort)));
    },
    async upsert(entries) {
      if (!Array.isArray(entries)) throw failure("DOCUMENT_UPLOAD_QUEUE_INVALID_INPUT");
      if (entries.length > config.maxEntries) throw failure("DOCUMENT_UPLOAD_QUEUE_FULL");
      const now = config.now(), selected = entries.map(entry => rowFor(scope, entry, now));
      if (new Set(selected.map(row => row.id)).size !== selected.length) throw failure("DOCUMENT_UPLOAD_QUEUE_INVALID_INPUT");
      return ordered(() => transaction(config, expected, (store, done, abort) => ownRows(store, scope, config, rows => {
        const merged = new Map(rows.map(row => [row.id, row]));
        for (const row of selected) merged.set(row.id, { ...row, createdAt: merged.get(row.id)?.createdAt ?? row.createdAt });
        if (merged.size > config.maxEntries || [...merged.values()].reduce((total, row) => total + row.size, 0) > config.maxBytes) {
          abort(failure("DOCUMENT_UPLOAD_QUEUE_FULL")); return;
        }
        for (const row of selected) store.put(merged.get(row.id));
        done();
      }, abort)));
    },
    async remove(values) {
      const selected = ids(values);
      return ordered(() => transaction(config, expected, (store, done) => { for (const id of selected) store.delete(key(scope, id)); done(); }));
    },
    async clear() {
      return ordered(() => transaction(config, expected, (store, done, abort) => {
        let request;
        try { request = store.index("owner").openKeyCursor(scope); } catch (error) { abort(error); return; }
        request.onsuccess = () => { const cursor = request.result; if (!cursor) { done(); return; } store.delete(cursor.primaryKey); cursor.continue(); };
      }));
    },
  };
}

/** Logout revokes all current writers before deleting browser copies, including writes still opening the database. */
export function clearDocumentArchiveUploadQueues() {
  revokeWriters();
  try { queueControlChannel()?.postMessage({ type: "clear" }); } catch {}
  const defaults = configFor({});
  if (defaults.indexedDB) remember(defaults);
  const targets = [...knownDatabases].filter(config => config.indexedDB);
  const operation = clearBarrier.catch(() => undefined).then(async () => {
    for (const config of targets) await transaction(config, generation, (store, done) => { store.clear(); done(); }, true);
  });
  clearBarrier = operation.catch(() => undefined);
  return operation;
}
