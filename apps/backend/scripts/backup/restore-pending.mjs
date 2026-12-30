import crypto from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolvePersistentStorageRoot } from "../storage/persistent-storage-root.mjs";

function storageRoot() {
  return resolvePersistentStorageRoot();
}

const requestFile = path.join(storageRoot(), "system", "restore-request.json");
const resultFile = path.join(storageRoot(), "system", "restore-result.json");
const MAX_RESTORE_RECORD_BYTES = 64 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const SHA256 = /^[a-f0-9]{64}$/u;

function restoreError(code) {
  return Object.assign(new Error(code), { code });
}

function digest(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

async function readRestoreRecord(file) {
  const observed = await fs.lstat(file).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!observed) return null;
  if (!observed.isFile() || observed.isSymbolicLink() || observed.nlink !== 1
    || observed.size < 1 || observed.size > MAX_RESTORE_RECORD_BYTES) throw restoreError("RESTORE_RECORD_INVALID");
  const handle = await fs.open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
  try {
    const before = await handle.stat();
    if (before.dev !== observed.dev || before.ino !== observed.ino || before.size !== observed.size) throw restoreError("RESTORE_RECORD_CHANGED");
    const buffer = Buffer.alloc(MAX_RESTORE_RECORD_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = await handle.read(buffer, length, buffer.length - length, length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    const bytes = buffer.subarray(0, length);
    const after = await handle.stat();
    if (bytes.length > MAX_RESTORE_RECORD_BYTES || bytes.length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs
      || after.ctimeMs !== before.ctimeMs) throw restoreError("RESTORE_RECORD_CHANGED");
    let value;
    try { value = JSON.parse(bytes.toString("utf8")); } catch { throw restoreError("RESTORE_RECORD_INVALID"); }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw restoreError("RESTORE_RECORD_INVALID");
    return { value, sha256: digest(bytes) };
  } finally { await handle.close(); }
}

function validRequestIdentity(request) {
  return request.schemaVersion === 1 && typeof request.backupId === "string" && Boolean(request.backupId)
    && request.backupId.length <= 256 && typeof request.backupPath === "string"
    && path.isAbsolute(request.backupPath) && Number.isFinite(Date.parse(request.requestedAt))
    && (request.backupDirectory === undefined || typeof request.backupDirectory === "string")
    && (request.safetyBackupId === undefined || (typeof request.safetyBackupId === "string" && Boolean(request.safetyBackupId)));
}

/** A failed/interrupted restore is never interpreted as an absent request. */
export async function inspectPendingRestoreStart() {
  const record = await readRestoreRecord(requestFile);
  if (!record) return { state: "absent" };
  const request = record.value;
  if (!validRequestIdentity(request)) throw restoreError("RESTORE_REQUEST_INVALID");
  if (request.status === "pending-restart") return { state: "pending", request, sha256: record.sha256 };
  if (request.status !== "completed") throw restoreError("RESTORE_INCOMPLETE_START_BLOCKED");

  // Legacy {ok:true} result files predate operation binding and cannot prove
  // that this particular request completed before a crash.
  const result = await readRestoreRecord(resultFile);
  const receipt = result?.value;
  if (!receipt || receipt.schemaVersion !== 2 || receipt.status !== "completed" || receipt.ok !== true
    || !UUID.test(String(request.operationId || "")) || receipt.operationId !== request.operationId
    || receipt.backupId !== request.backupId || receipt.safetyBackupId !== (request.safetyBackupId || null)
    || !SHA256.test(String(request.backupManifestSha256 || "")) || receipt.backupManifestSha256 !== request.backupManifestSha256
    || !SHA256.test(String(receipt.requestSha256 || "")) || receipt.requestSha256 !== record.sha256
    || !Number.isFinite(Date.parse(request.restoredAt)) || receipt.restoredAt !== request.restoredAt) {
    throw restoreError("RESTORE_COMPLETION_RECEIPT_INVALID");
  }
  return { state: "completed", request, receipt, sha256: record.sha256 };
}

/** Legacy startup hook is now only a gate. The host receiver owns the
 * maintenance profile, writer fence, staging and publication; a backend slot
 * can never turn a pending JSON record into restore authority. */
export async function restorePendingBackup() {
  const start = await inspectPendingRestoreStart();
  if (start.state === "absent") return { state: "absent" };
  throw restoreError("RESTORE_HOST_RECEIVER_REQUIRED");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await restorePendingBackup(); }
  catch (error) {
    console.error("[bonni-core] Wiederherstellung fehlgeschlagen:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
