import { isArchiveFileId } from "../../api/archiveReferencesApi.js";

/** A session holds one authorized source ID; no file bytes or credentials enter the clipboard. */
export function archiveClipboardEntry(file, ownerKey) {
  if (typeof ownerKey !== "string" || !ownerKey || file?.type !== "file" || !isArchiveFileId(file.id)
    || (file.sourceFileId !== undefined && file.sourceFileId !== file.id) || file.canCopy !== true
    || file.permissions?.read === false || file.permissions?.copy === false
    || file.folder?.permissions?.read === false || file.folder?.permissions?.copy === false) return null;
  const name = typeof file.displayName === "string" && file.displayName.trim() ? file.displayName : file.originalName;
  if (typeof name !== "string" || !name.trim() || name.length > 512 || /[\u0000-\u001f\u007f]/u.test(name)) return null;
  return Object.freeze({ sourceFileId: file.id, displayName: name.trim(), ownerKey });
}
