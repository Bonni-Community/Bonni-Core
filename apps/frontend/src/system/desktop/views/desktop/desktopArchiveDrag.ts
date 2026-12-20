/** A drag carries a reference only. Core reauthorizes fileId before submission. */
export const ARCHIVE_FILE_DRAG_TYPE = "application/x-bonni-archive-file";
export const DOCUMENT_SUBMISSION_TARGETS = new Set(["stueberl", "kontor"]);

function text(value: unknown, limit: number) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

export function parseArchiveFileDrop(raw: unknown, ownerScope: unknown) {
  if (typeof raw !== "string" || raw.length > 32768 || typeof ownerScope !== "string" || !ownerScope) return null;
  try {
    const payload = JSON.parse(raw);
    if (!payload || payload.ownerKey !== ownerScope || !payload.file || typeof payload.file !== "object") return null;
    const id = text(payload.file.id, 500);
    if (!id || payload.file.id !== id || payload.fileId !== id) return null;
    const size = payload.file.sizeBytes;
    return {
      id,
      displayName: text(payload.file.displayName, 512) || text(payload.file.originalName, 512) || "Dokument",
      originalName: text(payload.file.originalName, 512),
      mimeType: text(payload.file.mimeType, 150) || "application/octet-stream",
      ...(Number.isSafeInteger(size) && size >= 0 ? { sizeBytes: size } : {}),
    };
  } catch { return null; }
}
