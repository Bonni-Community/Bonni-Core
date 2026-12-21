import { moduleServicesRegistry } from '../../../../core/module-services/module-services-runtime.js';
import { changeDocumentAccess, recognizeDocument } from "./business.service.js";
import http, { Router, type Request, type Response, type NextFunction } from '@bonni/core-http';
import { createDocumentArchiveService, DocumentArchiveError, type DocumentArchiveService } from './document-archive.service.js';
import { documentArchiveUploadId } from './document-archive.contracts.js';

type Authenticate = (req: Request, res: Response, next: NextFunction) => unknown;
const authenticate: Authenticate = async (req, res, next) => {
  const { requireAuth } = await import('../../../../platform/security/identity/middleware/requireAuth.js');
  return requireAuth(req, res, next);
};
const messages: Record<string, string> = {
  UNAUTHENTICATED: 'Eine aktive persönliche Anmeldung ist erforderlich.',
  DOCUMENT_ARCHIVE_REVISION_CHANGED: 'Die Zuordnung oder Freigabe wurde bereits geändert. Bitte lade die Dokumentenablage neu.',
  DOCUMENT_ARCHIVE_FILE_MISSING: 'Diese Datei ist in deiner Dokumentenablage nicht verfügbar.',
  DOCUMENT_ARCHIVE_FORMAT_INVALID: 'Die Datei stimmt nicht mit ihrem Dateityp überein.',
  DOCUMENT_ARCHIVE_SOURCE_INVALID: 'Die Unterlage konnte nicht bestätigt werden.',
  DOCUMENT_ARCHIVE_PATH_INVALID: 'Der Pfad der Dokumentenablage ist ungültig.',
  DOCUMENT_ARCHIVE_REQUEST_INVALID: 'Die Anfrage enthält nicht erlaubte Angaben.',
  DOCUMENT_ARCHIVE_FOLDER_NOT_FOUND: 'Dieser Ordner der Dokumentenablage wurde nicht gefunden.',
  DOCUMENT_ARCHIVE_ACCESS_CHANGED: 'Die Zugriffsrechte haben sich geändert. Öffne die Dokumentenablage erneut.',
  DOCUMENT_ARCHIVE_LIMIT: 'Die Dokumentenablage überschreitet die zugelassene Größe und konnte nicht vollständig geladen werden.',
  DOCUMENT_ARCHIVE_TIMEOUT: 'Die Dokumentenablage konnte nicht rechtzeitig vollständig geladen werden.',
  DOCUMENT_ARCHIVE_BUSY: 'Die Dokumentenablage wird gerade geladen. Versuche es erneut.',
  DOCUMENT_ARCHIVE_READ_ONLY: 'Die Dokumentenablage ist schreibgeschützt.',
  DOCUMENT_ARCHIVE_UPLOAD_DENIED: 'Dateien können hier nicht entgegengenommen werden.',
  DOCUMENT_ARCHIVE_UPLOAD_INVALID: 'Die ausgewählte Datei oder ihr Name ist ungültig.',
  DOCUMENT_ARCHIVE_UPLOAD_TOO_LARGE: 'Die ausgewählte Datei überschreitet die zugelassene Größe.',
  DOCUMENT_ARCHIVE_CONTENT_TYPE_INVALID: 'Die Datei muss als Binärdatei übertragen werden.',
  DOCUMENT_ARCHIVE_UPLOAD_ID_INVALID: 'Der Uploadauftrag ist ungültig.',
  DOCUMENT_ARCHIVE_UPLOAD_CONFLICT: 'Dieser Uploadauftrag gehört zu einer anderen Datei.',
  DOCUMENT_ARCHIVE_UPLOAD_STALE: 'Die bereits gespeicherte Datei ist nicht mehr verfügbar. Bitte prüfe die Dokumentenablage.',
};
function errorResponse(res: Response, error: unknown) {
  if (error instanceof DocumentArchiveError && messages[error.code]) return res.status(error.statusCode).json({ error: { code: error.code, message: messages[error.code] } });
  const status = (error as { statusCode?: unknown; status?: unknown } | null)?.statusCode ?? (error as { status?: unknown } | null)?.status;
  if (status === 400) return res.status(400).json({ error: { code: 'DOCUMENT_ARCHIVE_UPLOAD_INVALID', message: messages.DOCUMENT_ARCHIVE_UPLOAD_INVALID } });
  if (status === 413) return res.status(413).json({ error: { code: 'DOCUMENT_ARCHIVE_UPLOAD_TOO_LARGE', message: messages.DOCUMENT_ARCHIVE_UPLOAD_TOO_LARGE } });
  if (status === 401) return res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: messages.UNAUTHENTICATED } });
  if (status === 403 || status === 404 || status === 409) return res.status(409).json({ error: { code: 'DOCUMENT_ARCHIVE_ACCESS_CHANGED', message: messages.DOCUMENT_ARCHIVE_ACCESS_CHANGED } });
  return res.status(503).json({ error: { code: 'DOCUMENT_ARCHIVE_UNAVAILABLE', message: 'Die Dokumentenablage ist momentan nicht verfügbar.' } });
}
function uploadLimit() {
  const configured = Number(process.env.ARCHIVE_UPLOAD_LIMIT_BYTES || 25 * 1024 * 1024);
  return Number.isSafeInteger(configured) && configured > 0 ? configured : 25 * 1024 * 1024;
}
function uploadHeaders(req: Request) {
  if (Object.keys(req.query ?? {}).length || Object.keys(req.headers).some(key => key.startsWith('x-archive-') && !['x-archive-original-name', 'x-archive-display-name', 'x-archive-content-type', 'x-archive-upload-id'].includes(key))) {
    throw new DocumentArchiveError('DOCUMENT_ARCHIVE_REQUEST_INVALID', 400);
  }
  if (req.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/octet-stream' || req.get('content-encoding')) {
    throw new DocumentArchiveError('DOCUMENT_ARCHIVE_CONTENT_TYPE_INVALID', 415);
  }
  const header = (name: string, required = false) => {
    const raw = req.get(name);
    if (raw === undefined && !required) return undefined;
    if (typeof raw !== 'string' || raw.length > 3072) throw new DocumentArchiveError('DOCUMENT_ARCHIVE_UPLOAD_INVALID', 400);
    let value: string;
    try { value = decodeURIComponent(raw); } catch { throw new DocumentArchiveError('DOCUMENT_ARCHIVE_UPLOAD_INVALID', 400); }
    if ((required && !value.trim()) || /[\u0000-\u001f\u007f]/u.test(value)) throw new DocumentArchiveError('DOCUMENT_ARCHIVE_UPLOAD_INVALID', 400);
    return value;
  };
  const uploadId = header('x-archive-upload-id');
  return { originalName: header('x-archive-original-name', true), displayName: header('x-archive-display-name'), mimeType: header('x-archive-content-type'),
    ...(uploadId === undefined ? {} : { uploadId: documentArchiveUploadId(uploadId) }) };
}
/** Authentication and intake-header validation run before any body parsing or storage operation. */
export function createDocumentArchiveRouter(serviceValue?: DocumentArchiveService, options: { authenticate?: Authenticate; changeAccess?: typeof changeDocumentAccess; recognize?: typeof recognizeDocument } = {}) {
  const router = Router(); let service = serviceValue;
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer'); return next(); });
  router.use(options.authenticate ?? authenticate);
  router.use((req, res, next) => {
    if (typeof req.auth?.accountId !== 'string' || !req.auth.accountId) return errorResponse(res, new DocumentArchiveError('UNAUTHENTICATED', 401));
    const business = /^\/files\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\/(?:business|recognition)\/?$/u.test(req.path);
    if (business && req.method === 'POST') return next();
    if (req.method !== 'GET' && !(req.method === 'POST' && req.path.replace(/\/$/u, '') === '/files')) {
      res.set('Allow', business || req.path.replace(/\/$/u, '') === '/files' ? 'POST' : 'GET');
      return errorResponse(res, new DocumentArchiveError('DOCUMENT_ARCHIVE_READ_ONLY', 405));
    }
    return next();
  });
  router.get('/', async (req, res) => {
    try {
      const query = req.query ?? {};
      if (Object.entries(query).some(([key, value]) => key !== 'path' || typeof value !== 'string')
        || req.body !== undefined && req.body !== null || Number(req.get('content-length') ?? 0) > 0 || req.get('transfer-encoding')) {
        throw new DocumentArchiveError('DOCUMENT_ARCHIVE_REQUEST_INVALID', 400);
      }
      service ??= createDocumentArchiveService();
      return res.json(await service.list(req.auth.accountId, query.path ?? ''));
    } catch (error) { return errorResponse(res, error); }
  });
  router.get('/uploads/:uploadId', async (req, res) => {
    try {
      if (Object.keys(req.query ?? {}).length || req.body !== undefined && req.body !== null
        || Number(req.get('content-length') ?? 0) > 0 || req.get('transfer-encoding')) {
        throw new DocumentArchiveError('DOCUMENT_ARCHIVE_REQUEST_INVALID', 400);
      }
      const uploadId = documentArchiveUploadId(req.params?.uploadId);
      service ??= createDocumentArchiveService();
      return res.json(await service.status(req.auth.accountId, uploadId));
    } catch (error) { return errorResponse(res, error); }
  });
  router.get('/recognition', async (req,res) => {
    try {
      if (Object.keys(req.query ?? {}).length || req.body != null || Number(req.get('content-length') ?? 0)>0 || req.get('transfer-encoding'))
        throw new DocumentArchiveError('DOCUMENT_ARCHIVE_REQUEST_INVALID',400);
      return res.json({ok:true,available:moduleServicesRegistry.documentClassificationAvailable(req.auth.accountId)});
    } catch (error) { return errorResponse(res,error); }
  });
  router.post('/files/:fileId/recognition', http.json({limit:'2kb',inflate:false}), async (req,res) => {
    try {
      if (Object.keys(req.query ?? {}).length || req.get('content-type')?.split(';',1)[0]?.trim().toLowerCase() !== 'application/json')
        throw new DocumentArchiveError('DOCUMENT_ARCHIVE_REQUEST_INVALID',400);
      return res.json(await (options.recognize ?? recognizeDocument)(req.auth.accountId,req.params.fileId,req.body));
    } catch (error) { return errorResponse(res,error); }
  });
  router.post('/files/:fileId/business', http.json({limit:'4kb',inflate:false}), async (req,res) => {
    try {
      if (Object.keys(req.query ?? {}).length || req.get('content-type')?.split(';',1)[0]?.trim().toLowerCase() !== 'application/json')
        throw new DocumentArchiveError('DOCUMENT_ARCHIVE_REQUEST_INVALID',400);
      return res.json(await (options.changeAccess ?? changeDocumentAccess)(req.auth.accountId,req.params.fileId,req.body));
    } catch (error) { return errorResponse(res,error); }
  });
  router.post('/files', (req, res, next) => {
    try { uploadHeaders(req); return next(); } catch (error) { return errorResponse(res, error); }
  }, (req, res, next) => {
    return http.raw({ type: 'application/octet-stream', limit: uploadLimit(), inflate: false })(req, res, error => error ? errorResponse(res, error) : next());
  }, async (req, res) => {
    try {
      const headers = uploadHeaders(req);
      if (!Buffer.isBuffer(req.body) || req.body.length < 1) throw new DocumentArchiveError('DOCUMENT_ARCHIVE_UPLOAD_INVALID', 400);
      service ??= createDocumentArchiveService();
      return res.status(201).json(await service.upload(req.auth.accountId, { ...headers, bytes: req.body }));
    } catch (error) { return errorResponse(res, error); }
  });
  return router;
}
export const documentArchiveRouter = createDocumentArchiveRouter();
