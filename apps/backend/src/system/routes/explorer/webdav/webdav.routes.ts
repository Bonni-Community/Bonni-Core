import http, { Router, type Request, type Response, type NextFunction } from '@bonni/core-http';
import { WebdavClientError } from './webdav-contracts.js';
import { WebdavConnectionError, webdavRevision } from './webdav-repository.js';
import { createWebdavConnectionService, webdavConfigInput, type WebdavConnectionService } from './webdav-service.js';

const MESSAGES: Record<string, string> = {
  WEBDAV_CONFIG_INVALID: 'Die WebDAV-Verbindungsdaten sind ungültig.',
  WEBDAV_CONNECTION_ID_INVALID: 'Die WebDAV-Verbindung ist ungültig.',
  WEBDAV_CONNECTION_NOT_FOUND: 'Diese persönliche WebDAV-Verbindung wurde nicht gefunden.',
  WEBDAV_ACCOUNT_INACTIVE: 'Eine aktive persönliche Anmeldung ist erforderlich.',
  WEBDAV_PERSONAL_ACCOUNT_REQUIRED: 'Diese Funktion benötigt ein persönliches Benutzerkonto.',
  WEBDAV_REVISION_REQUIRED: 'Lade den aktuellen Verbindungsstand vor der Änderung.',
  WEBDAV_REVISION_CONFLICT: 'Die Verbindung wurde inzwischen geändert. Lade sie erneut.',
  WEBDAV_PASSWORD_REENTRY_REQUIRED: 'Gib für das geänderte Ziel oder Benutzerkonto das Passwort erneut ein.',
  WEBDAV_STORAGE_UNAVAILABLE: 'Der geschützte Verbindungsspeicher ist momentan nicht verfügbar.',
  WEBDAV_CONNECTION_LIMIT: 'Die maximale Zahl persönlicher WebDAV-Verbindungen ist erreicht.',
  WEBDAV_READ_ONLY: 'Diese WebDAV-Verbindung ist schreibgeschützt.',
  WEBDAV_TARGET_EXISTS: 'Am Ziel existiert bereits eine Datei oder ein Ordner mit diesem Namen.',
  WEBDAV_UPLOAD_INVALID: 'Die Datei überschreitet die zugelassene Größe oder ist ungültig.',
  WEBDAV_PATH_INVALID: 'Der WebDAV-Pfad ist ungültig.',
  WEBDAV_DIRECTORY_DELETE_UNSUPPORTED: 'Ordner werden über diese WebDAV-Verbindung nicht gelöscht, da WebDAV dabei Inhalte rekursiv entfernen würde.',
  WEBDAV_REQUEST_INVALID: 'Die WebDAV-Anfrage enthält nicht erlaubte Angaben.',
  UNAUTHENTICATED: 'Eine aktive persönliche Anmeldung ist erforderlich.',
};
function safeError(error: unknown) {
  if (error instanceof WebdavClientError) return { status: error.statusCode, code: error.code, message: error.message, retryWithManual: error.retryWithManual };
  if (error instanceof WebdavConnectionError && MESSAGES[error.code]) return { status: error.statusCode, code: error.code, message: MESSAGES[error.code], retryWithManual: false };
  return { status: 503, code: 'WEBDAV_SERVICE_UNAVAILABLE', message: 'Die WebDAV-Verbindung ist momentan nicht verfügbar.', retryWithManual: false };
}
const invalid = (): never => { throw new WebdavConnectionError('WEBDAV_REQUEST_INVALID', 400); };
const actor = (req: Request) => {
  const owner = req.auth?.accountId;
  if (typeof owner !== 'string' || !owner) throw new WebdavConnectionError('UNAUTHENTICATED', 401);
  return owner;
};
function query(req: Request, keys: string[]) {
  if (Object.entries(req.query || {}).some(([key, value]) => !keys.includes(key) || typeof value !== 'string')) invalid();
  return (req.query || {}) as Record<string, string>;
}
function noBody(req: Request) {
  if (req.body !== undefined && req.body !== null || Number(req.get('content-length') || 0) > 0 || req.get('transfer-encoding')) invalid();
}
function body(req: Request, keys: string[], required = keys) {
  const value = req.body;
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !keys.includes(key)) || required.some(key => typeof value[key] !== 'string')) invalid();
  return value as Record<string, string>;
}
function revision(req: Request) {
  const value = req.get('If-Match');
  if (typeof value !== 'string' || !/^(?:"[1-9][0-9]{0,14}"|[1-9][0-9]{0,14})$/.test(value)) {
    throw new WebdavConnectionError('WEBDAV_REVISION_REQUIRED', 428);
  }
  return webdavRevision(Number(value.replaceAll('"', '')));
}
type Authenticate = (req: Request, res: Response, next: NextFunction) => unknown;
const defaultAuthenticate: Authenticate = async (req, res, next) => {
  const { requireAuth } = await import('../../../../platform/security/identity/middleware/requireAuth.js');
  return requireAuth(req, res, next);
};

/** Authentication is deliberately before parsing or any remote/client operation. */
export function createWebdavConnectionsRouter(serviceValue?: WebdavConnectionService, options: { authenticate?: Authenticate } = {}) {
  const router = Router();
  let service = serviceValue;
  const current = () => service ??= createWebdavConnectionService();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer'); return next(); });
  router.use(options.authenticate ?? defaultAuthenticate);
  router.use((req, res, next) => {
    try { actor(req); return next(); }
    catch (error) { const result = safeError(error); return res.status(result.status).json({ error: { code: result.code, message: result.message, retryWithManual: false } }); }
  });
  const json = http.json({ limit: '16kb', inflate: false });
  const handle = (work: (req: Request, res: Response, owner: string) => Promise<unknown>, status = 200) => async (req: Request, res: Response) => {
    try { const result = await work(req, res, actor(req)); if (!res.headersSent) res.status(status).json(result); }
    catch (error) { const result = safeError(error); if (!res.headersSent) res.status(result.status).json({ error: { code: result.code, message: result.message, retryWithManual: result.retryWithManual } }); }
  };
  router.get('/', handle(async (req, _res, owner) => { query(req, []); return current().list(owner); }));
  router.post('/test', json, handle(async (req, _res, owner) => { query(req, []); return current().test(owner, webdavConfigInput(req.body)); }));
  router.post('/', json, handle(async (req, _res, owner) => { query(req, []); return current().create(owner, webdavConfigInput(req.body)); }, 201));
  router.patch('/:id', json, handle(async (req, _res, owner) => { query(req, []); return current().update(owner, String(req.params.id), webdavConfigInput(req.body), revision(req)); }));
  router.post('/:id/test', json, handle(async (req, _res, owner) => { query(req, []); body(req, []); return current().testSaved(owner, String(req.params.id)); }));
  router.delete('/:id', handle(async (req, _res, owner) => { query(req, []); noBody(req); return current().disconnect(owner, String(req.params.id), revision(req)); }));
  router.get('/:id/entries', handle(async (req, _res, owner) => { const q = query(req, ['path']); return current().listEntries(owner, String(req.params.id), q.path ?? ''); }));
  router.get('/:id/download', handle(async (req, res, owner) => {
    const q = query(req, ['path']), file = await current().download(owner, String(req.params.id), q.path);
    const name = encodeURIComponent(file.fileName).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    res.set('Content-Disposition', `attachment; filename="WebDAV-Datei"; filename*=UTF-8''${name}`);
    res.set('X-Content-Type-Options', 'nosniff'); res.type('application/octet-stream').send(file.bytes);
    return undefined;
  }));
  router.post('/:id/upload', http.raw({ type: 'application/octet-stream', limit: 25 * 1024 * 1024 }), handle(async (req, _res, owner) => {
    const q = query(req, ['path']); if (!Buffer.isBuffer(req.body) || req.get('content-type')?.split(';')[0] !== 'application/octet-stream' || req.get('content-encoding')) invalid();
    return current().upload(owner, String(req.params.id), q.path, req.body);
  }));
  router.post('/:id/folders', json, handle(async (req, _res, owner) => { query(req, []); return current().mkdir(owner, String(req.params.id), body(req, ['path']).path); }));
  router.post('/:id/rename', json, handle(async (req, _res, owner) => { query(req, []); const v = body(req, ['from', 'to']); return current().rename(owner, String(req.params.id), v.from, v.to); }));
  router.delete('/:id/entry', handle(async (req, _res, owner) => {
    const q = query(req, ['path', 'kind']); if (typeof q.kind !== 'string' || !['file', 'directory'].includes(q.kind)) invalid();
    noBody(req);
    return current().remove(owner, String(req.params.id), q.path, q.kind as 'file' | 'directory');
  }));
  return router;
}
export const webdavConnectionsRouter = createWebdavConnectionsRouter();
