export class DocumentArchiveError extends Error {
  readonly code: string;
  readonly statusCode: number;
  constructor(code: string, statusCode: number) { super(code); this.name = 'DocumentArchiveError'; this.code = code; this.statusCode = statusCode; }
}
export function documentArchiveId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u.test(value);
}

/** A stable upload job identifier is scoped to the authenticated account, never an authorization token. */
export function documentArchiveUploadId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) {
    throw new DocumentArchiveError('DOCUMENT_ARCHIVE_UPLOAD_ID_INVALID', 400);
  }
  return value.toLowerCase();
}
