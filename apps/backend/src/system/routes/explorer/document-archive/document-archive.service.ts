import { createHash } from 'node:crypto';
import type { ArchiveFileCreatedRegistration } from '../archive-file.service.js';
import { createDocumentArchiveMembershipRepository, createDocumentArchiveUploadRepository, DocumentArchiveUploadReplay,
  type DocumentArchiveMembershipRepository, type DocumentArchiveUploadRepository, type DocumentArchiveUploadReceipt } from './document-archive.repository.js';
import { DocumentArchiveError, documentArchiveId, documentArchiveUploadId } from './document-archive.contracts.js';
export { DocumentArchiveError } from './document-archive.contracts.js';

/** Only explicitly received files are projected. Normal archive files never prepopulate this index. */
export const DOCUMENT_ARCHIVE_MAX_FOLDERS = 7;
export const DOCUMENT_ARCHIVE_CATEGORIES = [
  { path: 'documents', name: 'Dokumente' },
  { path: 'images', name: 'Bilder' },
  { path: 'audio', name: 'Musik' },
  { path: 'video', name: 'Videos' },
  { path: 'archives', name: 'Archive' },
  { path: 'programs', name: 'Programme' },
  { path: 'other', name: 'Sonstiges' },
] as const;
type Category = typeof DOCUMENT_ARCHIVE_CATEGORIES[number]['path'];
export const BUSINESS_FOLDERS = [
  { kind: 'TILL', path: 'documents/receipts', name: 'Kassenbons' },
  { kind: 'INVOICE', path: 'documents/invoices', name: 'Rechnungen' },
  { kind: 'CONTRACT', path: 'documents/contracts', name: 'Verträge' },
] as const;
export interface Business {
  kind: typeof BUSINESS_FOLDERS[number]['kind'] | null;
  revision: number;
  stueberl: boolean;
  kontor: boolean;
  suggested?: boolean;
  source?: 'helper';
}

/** Metadata eligibility is only a UI filter. Never infer a permission from the filename. */
export function businessEligible(originalName: string, mimeType: string): boolean {
  const extension = /\.(pdf|jpe?g|png|webp)$/iu.exec(originalName)?.[1]?.toLowerCase();
  if (!extension) return false;
  const mime = mimeType.split(';', 1)[0]?.trim().toLowerCase();
  const expected = extension === 'pdf' ? 'application/pdf' : 'image/' + (extension === 'jpg' ? 'jpeg' : extension);
  return !mime || mime === 'application/octet-stream' || mime === expected;
}

export function suggestBusinessKind(originalName: string): Business['kind'] {
  const words = originalName.normalize('NFKC').replace(/\.[^.]+$/u, '').toLowerCase().split(/[^\p{L}]+/u);
  const hits = new Set<Business['kind']>();
  for (const word of words) {
    if (/^(?:kassenbons?|kassenzettel|kassenbelege?|einkaufsbons?|bons?|receipt|quittung)$/u.test(word)) hits.add('TILL');
    if (/(?:rechnung(?:en)?|^invoices?)$/u.test(word)) hits.add('INVOICE');
    if (/(?:vertrag|verträge|vertraege|^contracts?)$/u.test(word)) hits.add('CONTRACT');
  }
  return hits.size === 1 ? [...hits][0]! : null;
}

type Permissions = { list?: boolean; read?: boolean; copy?: boolean; export?: boolean; [key: string]: unknown };
export interface DocumentArchiveSourceFolder { id: string; permissions: Permissions }
export interface DocumentArchiveSourceFile {
  id: string; folderId: string; displayName: string; originalName: string;
  downloadName?: string; mimeType: string; sizeBytes: number;
  createdAt?: string; modifiedAt?: string; updatedAt?: string;
  folder: { id: string; permissions: Permissions };
}
export interface DocumentArchiveReadPort {
  listBusiness?(accountId: string, fileIds: readonly string[]): Promise<Map<string, Business>>;
  workspace(accountId: string): Promise<{ accountId: string }>;
  sources(accountId: string, fileIds: readonly string[]): Promise<Array<{ id: string; folderId: string }>>;
  folder(accountId: string, folderId: string): Promise<DocumentArchiveSourceFolder>;
  files(accountId: string, folderId: string, fileIds: readonly string[]): Promise<DocumentArchiveSourceFile[]>;
}
const defaultPort: DocumentArchiveReadPort = {
  async listBusiness(accountId, fileIds) { return (await import('./business.service.js')).listBusiness(accountId, fileIds); },
  async workspace(accountId) { return (await import('../archive-account.service.js')).getExistingArchiveWorkspace(accountId); },
  async sources(accountId, fileIds) {
    const database = (await import('../../../../core/database/database.js')).getPrismaClient();
    return database.archiveFile.findMany({ where: { id: { in: [...fileIds] }, createdByAccountId: accountId, deletedAt: null }, select: { id: true, folderId: true } });
  },
  async folder(accountId, folderId) {
    const context = await (await import('../archive-account.service.js')).getArchiveFolderAccessContext(accountId, folderId);
    return { id: context.folder.id, permissions: context.permissions };
  },
  async files(accountId, folderId, fileIds) { return (await import('../archive-file.service.js')).listArchiveFiles(accountId, folderId, fileIds); },
};
export interface DocumentArchiveUploadInput { bytes: Buffer; originalName: unknown; displayName?: unknown; mimeType?: unknown; uploadId?: unknown }
export interface DocumentArchiveUploadPort {
  workspace(accountId: string): Promise<{ accountId: string; roots: Array<DocumentArchiveSourceFolder & { kind: string; readOnly: boolean; shared?: boolean }> }>;
  upload(accountId: string, folderId: string, input: DocumentArchiveUploadInput, registration: ArchiveFileCreatedRegistration, internal?: { allowEmpty?: boolean }): Promise<{ file: DocumentArchiveSourceFile }>;
}
const defaultUploadPort: DocumentArchiveUploadPort = {
  async workspace(accountId) { return (await import('../archive-account.service.js')).getArchiveWorkspace(accountId); },
  async upload(accountId, folderId, input, registration, internal) { return (await import('../archive-file.service.js')).uploadArchiveFile(accountId, folderId, input, { registerCreated: registration, allowEmpty: internal?.allowEmpty === true }); },
};
const fail = (code: string, status = 400): never => { throw new DocumentArchiveError(code, status); };
const readable = (permissions: Permissions) => permissions.list === true || permissions.read === true;
const id = documentArchiveId;
const permissions = Object.freeze({ list: true, read: true, copy: false, deposit: false, write: false, manage: false, share: false, export: false });
export function documentArchiveFolder(path: string, name: string) {
  return { id: `doc-archive:${path}`, name, type: 'folder' as const, kind: 'DOCUMENT_ARCHIVE', documentArchivePath: path, documentArchive: true, readOnly: true, systemManaged: true, permissions };
}
export type DocumentArchiveFolder = ReturnType<typeof documentArchiveFolder>;
type SafeFile = {
  business?: Business;
  id: string; sourceFileId: string; sourceFolderId: string; folderId: string; type: 'file';
  displayName: string; originalName: string; downloadName: string; mimeType: string; sizeBytes: number;
  createdAt?: string; modifiedAt?: string; updatedAt?: string;
  readOnly: true; documentArchive: true; canRename: false; canCopy: boolean; canDownload: boolean;
};
type Node = { folder: DocumentArchiveFolder; children: Node[]; files: SafeFile[] };

const EXTENSIONS: ReadonlyArray<[Category, ReadonlySet<string>]> = [
  ['documents', new Set('pdf txt md rtf doc docx odt xls xlsx ods csv ppt pptx odp epub pages numbers key'.split(' '))],
  ['images', new Set('jpg jpeg png gif bmp webp svg avif heic heif tiff tif ico raw dng psd'.split(' '))],
  ['audio', new Set('mp3 wav flac aac m4a ogg oga opus wma aiff aif mid midi'.split(' '))],
  ['video', new Set('mp4 m4v mov avi mkv webm wmv mpeg mpg 3gp mts m2ts'.split(' '))],
  ['archives', new Set('zip rar 7z tar gz bz2 xz tgz tbz2 zst iso'.split(' '))],
  ['programs', new Set('exe msi msix appx appimage deb rpm dmg pkg apk jar bat cmd sh ps1'.split(' '))],
];
/** Names chosen by the user are deliberately excluded from classification. */
export function documentArchiveCategory(originalName: string, mimeType: string): Category {
  const extension = /\.([a-z0-9]+)$/i.exec(originalName)?.[1]?.toLowerCase();
  if (extension) for (const [category, extensions] of EXTENSIONS) if (extensions.has(extension)) return category;
  const mime = mimeType.toLowerCase().split(';', 1)[0]?.trim() ?? '';
  if (mime.startsWith('image/')) return 'images';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (/^(?:text\/|application\/(?:pdf|rtf|json|xml|epub\+zip|msword|vnd\.(?:openxmlformats|oasis\.opendocument|ms-excel|ms-powerpoint)))/.test(mime)) return 'documents';
  if (/^application\/(?:zip|x-(?:zip-compressed|rar-compressed|7z-compressed|tar|gzip|bzip2|xz)|gzip|vnd\.rar)$/.test(mime)) return 'archives';
  if (/^application\/(?:x-(?:msdownload|executable|sharedlib|debian-package|rpm)|vnd\.(?:microsoft\.portable-executable|android\.package-archive))$/.test(mime)) return 'programs';
  return 'other';
}
export function validateDocumentArchivePath(value: unknown): string {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > 1024) return fail('DOCUMENT_ARCHIVE_PATH_INVALID');
  const segments = value.split('/');
  const yearStart = BUSINESS_FOLDERS.some(folder => folder.path === segments.slice(0, 2).join('/')) ? 2 : 1;
  if (segments.length > 24 || !DOCUMENT_ARCHIVE_CATEGORIES.some(category => category.path === segments[0])
    || segments.slice(yearStart).some(segment => !/^(?:y-(?:[1-9][0-9]{3}|undated)|r-(?:[1-9][0-9]{3}|undated)-(?:[1-9][0-9]{3}|undated))$/.test(segment))) {
    return fail('DOCUMENT_ARCHIVE_PATH_INVALID');
  }
  return value;
}
function fileYear(file: SafeFile): string {
  for (const value of [file.createdAt, file.modifiedAt, file.updatedAt]) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) continue;
    const date = new Date(value), year = date.getUTCFullYear();
    if (Number.isFinite(date.getTime()) && year >= 1000 && year <= 9999) return String(year);
  }
  return 'undated';
}
function safeFile(file: DocumentArchiveSourceFile, folderId: string): SafeFile {
  if (!id(file.id) || file.folderId !== folderId || file.folder?.id !== folderId || !readable(file.folder.permissions)
    || typeof file.originalName !== 'string' || typeof file.displayName !== 'string' || typeof file.mimeType !== 'string'
    || !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0) return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
  const eligible = file.sizeBytes > 0 && businessEligible(file.originalName, file.mimeType);
  const kind = eligible ? suggestBusinessKind(file.originalName) : null;
  return {
    ...(eligible ? { business: { kind, revision: 0, stueberl: false, kontor: false, ...(kind ? { suggested: true } : {}) } } : {}),
    id: file.id, sourceFileId: file.id, sourceFolderId: folderId, folderId,
    type: 'file', displayName: file.displayName, originalName: file.originalName,
    downloadName: typeof file.downloadName === 'string' ? file.downloadName : file.originalName,
    mimeType: file.mimeType, sizeBytes: file.sizeBytes,
    ...(typeof file.createdAt === 'string' ? { createdAt: file.createdAt } : {}),
    ...(typeof file.modifiedAt === 'string' ? { modifiedAt: file.modifiedAt } : {}),
    ...(typeof file.updatedAt === 'string' ? { updatedAt: file.updatedAt } : {}),
    readOnly: true, documentArchive: true, canRename: false,
    canCopy: file.folder.permissions.copy === true,
    canDownload: file.folder.permissions.read === true || file.folder.permissions.copy === true,
  };
}
const yearName = (year: string) => year === 'undated' ? 'Ohne Datum' : year;

/** Content identity for retry handling; display-name edits do not create a second accepted file. */
function uploadFingerprint(input: DocumentArchiveUploadInput, allowEmpty = false): string {
  if (!Buffer.isBuffer(input.bytes) || input.bytes.length < 1 && !allowEmpty || typeof input.originalName !== 'string') return fail('DOCUMENT_ARCHIVE_UPLOAD_INVALID');
  const originalName = input.originalName.trim().normalize('NFKC').split(/[\\/]/u).pop() || '';
  if (!originalName || originalName.length > 255 || /[\u0000-\u001f\u007f]/u.test(originalName)) return fail('DOCUMENT_ARCHIVE_UPLOAD_INVALID');
  const rawMime = String(input.mimeType || 'application/octet-stream').trim().toLowerCase();
  const mimeType = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u.test(rawMime) ? rawMime : 'application/octet-stream';
  const content = createHash('sha256').update(input.bytes).digest('hex');
  return createHash('sha256').update(JSON.stringify([originalName, mimeType, input.bytes.length, content])).digest('hex');
}
function yearChildren(path: string, years: string[], byYear: Map<string, SafeFile[]>, depth: number, capacity = DOCUMENT_ARCHIVE_MAX_FOLDERS): Node[] {
  if (depth > 24) return fail('DOCUMENT_ARCHIVE_LIMIT', 413);
  if (years.length <= capacity) return years.map(year => ({
    folder: documentArchiveFolder(`${path}/y-${year}`, yearName(year)), children: [], files: byYear.get(year) ?? [],
  }));
  const size = Math.ceil(years.length / capacity), children: Node[] = [];
  for (let start = 0; start < years.length; start += size) {
    const group = years.slice(start, start + size), first = group[0]!, last = group[group.length - 1]!;
    const childPath = `${path}/r-${first}-${last}`;
    children.push({ folder: documentArchiveFolder(childPath, `${yearName(first)}–${yearName(last)}`), children: yearChildren(childPath, group, byYear, depth + 1), files: [] });
  }
  return children;
}
function projectedPath(file: SafeFile): string {
  return BUSINESS_FOLDERS.find(folder => folder.kind === file.business?.kind)?.path
    ?? documentArchiveCategory(file.originalName, file.mimeType);
}

function projection(files: SafeFile[]): Node {
  const root: Node = { folder: documentArchiveFolder('', 'Dokumentenablage'), children: [], files: [] };
  const groups = new Map<string, Map<string, SafeFile[]>>();
  for (const file of files) {
    const path = projectedPath(file);
    const byYear = groups.get(path) ?? new Map<string, SafeFile[]>();
    const year = fileYear(file), values = byYear.get(year) ?? [];
    values.push(file); byYear.set(year, values); groups.set(path, byYear);
  }
  function yearsFor(path: string, reserved = 0): Node[] {
    const byYear = groups.get(path);
    if (!byYear) return [];
    const years = [...byYear.keys()].sort((a, b) => a === 'undated' ? 1 : b === 'undated' ? -1 : Number(b) - Number(a));
    for (const values of byYear.values()) values.sort((a, b) => a.displayName.localeCompare(b.displayName, 'de') || a.id.localeCompare(b.id));
    return yearChildren(path, years, byYear, path.split('/').length + 1, DOCUMENT_ARCHIVE_MAX_FOLDERS - reserved);
  }
  for (const category of DOCUMENT_ARCHIVE_CATEGORIES) {
    const children: Node[] = [];
    if (category.path === 'documents') {
      for (const { path, name } of BUSINESS_FOLDERS) {
        if (groups.has(path)) children.push({ folder: documentArchiveFolder(path, name), children: yearsFor(path), files: [] });
      }
    }
    // Reserve room for the visible business folders before grouping unrelated years.
    children.push(...yearsFor(category.path, children.length));
    if (children.length) root.children.push({ folder: documentArchiveFolder(category.path, category.name), children, files: [] });
  }
  return root;
}

export interface DocumentArchiveOptions {
  port?: DocumentArchiveReadPort;
  uploadPort?: DocumentArchiveUploadPort;
  memberships?: DocumentArchiveMembershipRepository;
  uploads?: DocumentArchiveUploadRepository;
  limits?: { maxFolders?: number; maxFiles?: number; timeoutMs?: number; maxConcurrent?: number };
}
export function createDocumentArchiveService(options: DocumentArchiveOptions = {}) {
  const port = options.port ?? defaultPort;
  const uploadPort = options.uploadPort ?? defaultUploadPort;
  const memberships = options.memberships ?? createDocumentArchiveMembershipRepository();
  const uploads = options.uploads ?? createDocumentArchiveUploadRepository();
  const limits = { maxFolders: 1000, maxFiles: 5000, timeoutMs: 15_000, maxConcurrent: 2, ...options.limits };
  if (Object.values(limits).some(value => !Number.isSafeInteger(value) || value <= 0)) throw new TypeError('Invalid document archive bounds');
  const uploadResult = (file: SafeFile) => ({ ok: true, file, documentArchive: true, documentArchivePath: projectedPath(file) });
  async function applyBusiness(accountId: string, files: SafeFile[]) {
    if (!port.listBusiness) return;
    const eligible = files.filter(file => file.business);
    if (!eligible.length) return;
    const states = await port.listBusiness(accountId, eligible.map(file => file.id));
    for (const file of eligible) {
      const state = states.get(file.id);
      if (!state) continue;
      const { kind, revision, stueberl, kontor } = state;
      if ((state.source !== undefined && (state.source !== 'helper' || !kind)) || !Number.isSafeInteger(revision) || revision < 1 || typeof stueberl !== 'boolean' || typeof kontor !== 'boolean'
        || (kind === null ? stueberl || kontor : !BUSINESS_FOLDERS.some(folder => folder.kind === kind))) {
        return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
      }
      // An explicit choice of null suppresses future suggestions for this original.
      file.business = { kind, revision, stueberl, kontor, ...(state.source ? {source:state.source} : {}) };
    }
  }
  async function storedUpload(accountId: string, receipt: DocumentArchiveUploadReceipt) {
    const workspace = await port.workspace(accountId);
    if (workspace.accountId !== accountId || receipt.accountId !== accountId) return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
    const memberIds = await memberships.list(accountId, limits.maxFiles);
    if (!memberIds.includes(receipt.sourceFileId)) return fail('DOCUMENT_ARCHIVE_UPLOAD_STALE', 409);
    const sources = await port.sources(accountId, [receipt.sourceFileId]);
    if (sources.length !== 1 || sources[0]?.id !== receipt.sourceFileId || !id(sources[0].folderId)) return fail('DOCUMENT_ARCHIVE_UPLOAD_STALE', 409);
    const folderId = sources[0].folderId;
    const folder = await port.folder(accountId, folderId);
    if (folder.id !== folderId || !readable(folder.permissions)) return fail('DOCUMENT_ARCHIVE_ACCESS_CHANGED', 409);
    const files = await port.files(accountId, folderId, [receipt.sourceFileId]);
    if (files.length !== 1 || files[0]?.id !== receipt.sourceFileId) return fail('DOCUMENT_ARCHIVE_UPLOAD_STALE', 409);
    const file = safeFile(files[0], folderId);
    await applyBusiness(accountId, [file]);
    return uploadResult(file);
  }
  let active = 0;
  return {
    async status(accountId: string, value: unknown) {
      if (!id(accountId)) return fail('UNAUTHENTICATED', 401);
      const uploadId = documentArchiveUploadId(value);
      const workspace = await port.workspace(accountId);
      if (workspace.accountId !== accountId) return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
      const receipt = await uploads.find(accountId, uploadId);
      if (!receipt) return { ok: true, uploadId, uploaded: false };
      return { ...await storedUpload(accountId, receipt), uploadId, uploaded: true };
    },
    async list(accountId: string, value: unknown = '') {
      if (!id(accountId)) return fail('UNAUTHENTICATED', 401);
      const path = validateDocumentArchivePath(value);
      if (active >= limits.maxConcurrent) return fail('DOCUMENT_ARCHIVE_BUSY', 503);
      active++;
      let expired = false;
      const deadline = Date.now() + limits.timeoutMs;
      const check = () => { if (expired || Date.now() >= deadline) return fail('DOCUMENT_ARCHIVE_TIMEOUT', 503); };
      const work = (async () => {
        check(); const workspace = await port.workspace(accountId); check();
        if (workspace.accountId !== accountId) return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
        const memberIds = await memberships.list(accountId, limits.maxFiles); check();
        if (!Array.isArray(memberIds) || memberIds.length > limits.maxFiles) return fail('DOCUMENT_ARCHIVE_LIMIT', 413);
        if (memberIds.some(fileId => !id(fileId))) return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
        const members = new Set(memberIds), byFolder = new Map<string, Set<string>>(), files = new Map<string, SafeFile>();
        const sources = members.size ? await port.sources(accountId, [...members]) : []; check();
        if (!Array.isArray(sources) || sources.length > limits.maxFiles) return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
        for (const source of sources) {
          if (!members.has(source.id) || !id(source.folderId)) return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
          const ids = byFolder.get(source.folderId) ?? new Set<string>(); ids.add(source.id); byFolder.set(source.folderId, ids);
          if (byFolder.size > limits.maxFolders) return fail('DOCUMENT_ARCHIVE_LIMIT', 413);
        }
        for (const [folderId, selected] of byFolder) {
          check(); const folder = await port.folder(accountId, folderId); check();
          if (folder.id !== folderId || !readable(folder.permissions)) return fail('DOCUMENT_ARCHIVE_ACCESS_CHANGED', 409);
          const found = await port.files(accountId, folderId, [...selected]); check();
          if (!Array.isArray(found)) return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
          for (const raw of found) {
            if (!selected.has(raw.id)) return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
            const file = safeFile(raw, folderId);
            if (files.has(file.id)) continue;
            if (files.size >= limits.maxFiles) return fail('DOCUMENT_ARCHIVE_LIMIT', 413);
            files.set(file.id, file);
          }
        }
        const visible = [...files.values()];
        check(); await applyBusiness(accountId, visible);
        check(); const root = projection(visible);
        let current = root; const trail = [root.folder];
        if (path) for (const segment of path.split('/')) {
          const nextPath = current.folder.documentArchivePath ? `${current.folder.documentArchivePath}/${segment}` : segment;
          const next = current.children.find(child => child.folder.documentArchivePath === nextPath);
          if (!next) return fail('DOCUMENT_ARCHIVE_FOLDER_NOT_FOUND', 404);
          current = next; trail.push(current.folder);
        }
        check();
        return { ok: true, folder: current.folder, entries: current.children.map(child => child.folder), files: current.files, trail, documentArchive: true, maxFolders: DOCUMENT_ARCHIVE_MAX_FOLDERS, capabilities: { upload: path === '' } };
      })().finally(() => { active--; });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { expired = true; reject(new DocumentArchiveError('DOCUMENT_ARCHIVE_TIMEOUT', 503)); }, limits.timeoutMs);
      });
      try { return await Promise.race([work, timedOut]); }
      finally { if (timer !== undefined) clearTimeout(timer); }
    },
    async upload(accountId: string, input: DocumentArchiveUploadInput, internal?: { allowEmpty?: boolean }) {
      if (!id(accountId)) return fail('UNAUTHENTICATED', 401);
      const uploadId = input.uploadId === undefined ? undefined : documentArchiveUploadId(input.uploadId);
      const fingerprint = uploadId ? uploadFingerprint(input, internal?.allowEmpty === true) : undefined;
      const workspace = await uploadPort.workspace(accountId);
      if (workspace.accountId !== accountId || !Array.isArray(workspace.roots)) return fail('DOCUMENT_ARCHIVE_SOURCE_INVALID', 503);
      const personal = workspace.roots.find(folder => folder.kind === 'PERSONAL' && folder.shared !== true && !folder.readOnly && folder.permissions.write === true);
      if (!personal || !id(personal.id)) return fail('DOCUMENT_ARCHIVE_UPLOAD_DENIED', 403);
      if (uploadId) {
        const receipt = await uploads.find(accountId, uploadId);
        if (receipt) {
          if (receipt.fingerprint !== fingerprint) return fail('DOCUMENT_ARCHIVE_UPLOAD_CONFLICT', 409);
          return { ...await storedUpload(accountId, receipt), reused: true };
        }
      }
      const registerMembership = memberships.registration(accountId);
      const registration = uploadId ? uploads.registration(accountId, uploadId, fingerprint!, registerMembership) : registerMembership;
      try {
        const result = await uploadPort.upload(accountId, personal.id, input, registration, internal?.allowEmpty === true ? { allowEmpty: true } : undefined);
        return uploadResult(safeFile(result.file, personal.id));
      } catch (error) {
        if (uploadId && error instanceof DocumentArchiveUploadReplay) return { ...await storedUpload(accountId, error.receipt), reused: true };
        throw error;
      }
    },
  };
}
export type DocumentArchiveService = ReturnType<typeof createDocumentArchiveService>;
