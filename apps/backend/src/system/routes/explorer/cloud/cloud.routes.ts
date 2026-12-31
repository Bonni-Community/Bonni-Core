import http, { Router, type Request, type Response, type NextFunction } from '@bonni/core-http';
import { randomUUID } from 'node:crypto';
import { cloudProvider } from './cloud-config.js';
import { CloudClientError } from './cloud-contracts.js';
import { CloudConnectionError, cloudRevision } from './cloud-repository.js';
import { createCloudConnectionService, cloudConfigInput, type CloudConnectionService } from './cloud-service.js';

const MESSAGES: Record<string, string> = {
  CLOUD_CONFIG_INVALID: 'Die Cloud-Verbindungsdaten sind ungültig.',
  CLOUD_CONNECTION_ID_INVALID: 'Die Cloud-Verbindung ist ungültig.',
  CLOUD_CONNECTION_NOT_FOUND: 'Diese persönliche Cloud-Verbindung wurde nicht gefunden.',
  CLOUD_ACCOUNT_INACTIVE: 'Eine aktive persönliche Anmeldung ist erforderlich.',
  CLOUD_PERSONAL_ACCOUNT_REQUIRED: 'Diese Funktion benötigt ein persönliches Benutzerkonto.',
  CLOUD_REVISION_REQUIRED: 'Lade den aktuellen Verbindungsstand vor der Änderung.',
  CLOUD_REVISION_CONFLICT: 'Die Verbindung wurde inzwischen geändert. Lade sie erneut.',
  CLOUD_STORAGE_UNAVAILABLE: 'Der geschützte Verbindungsspeicher ist momentan nicht verfügbar.',
  CLOUD_CONNECTION_LIMIT: 'Die maximale Zahl persönlicher Cloud-Verbindungen ist erreicht.',
  CLOUD_READ_ONLY: 'Diese Cloud-Verbindung ist schreibgeschützt.',
  CLOUD_TARGET_EXISTS: 'Am Ziel existiert bereits eine Datei oder ein Ordner mit diesem Namen.',
  CLOUD_UPLOAD_INVALID: 'Die Datei überschreitet die zugelassene Größe oder ist ungültig.',
  CLOUD_PATH_INVALID: 'Der Cloud-Pfad ist ungültig.',
  CLOUD_DIRECTORY_DELETE_UNSUPPORTED: 'Ordner werden über diese Cloud-Verbindung nicht gelöscht, da Cloud dabei Inhalte rekursiv entfernen würde.',
  CLOUD_REQUEST_INVALID: 'Die Cloud-Anfrage enthält nicht erlaubte Angaben.',
  CLOUD_CONFIGURATION_REQUIRED: 'Dieser Cloud-Anbieter muss zuerst durch die Administration eingerichtet werden.',
  CLOUD_CONFIG_ENV_MANAGED: 'Diese App-Konfiguration wird über die Serverumgebung verwaltet.',
  CLOUD_CLIENT_SECRET_REQUIRED: 'Für eine neue Client-ID muss das Client-Geheimnis erneut eingegeben werden.',
  CLOUD_GRANT_INVALID: 'Diese Cloud-Anmeldung ist ungültig, abgelaufen oder wurde bereits verwendet.',
  CLOUD_GRANT_LIMIT: 'Es sind zu viele Cloud-Anmeldungen gleichzeitig geöffnet.',
  CLOUD_OAUTH_FAILED: 'Die Cloud-Anmeldung konnte nicht abgeschlossen werden. Bitte beginne erneut.',
  CLOUD_RECONNECT_REQUIRED: 'Verbinde dieses Cloud-Konto erneut.',
  CLOUD_REAUTHORIZATION_REQUIRED: 'Für diese Änderung muss das Cloud-Konto erneut verbunden werden.',
  CLOUD_REFRESH_IN_PROGRESS: 'Die Cloud-Anmeldung wird erneuert. Lade die Ansicht erneut; bei einer unterbrochenen Erneuerung verbinde das Konto neu.',
  UNAUTHENTICATED: 'Eine aktive persönliche Anmeldung ist erforderlich.',
};
function safeError(error: unknown) {
  if (error instanceof CloudClientError) return { status: error.statusCode, code: error.code, message: error.message, retryWithManual: error.retryWithManual };
  if (error instanceof CloudConnectionError && MESSAGES[error.code]) return { status: error.statusCode, code: error.code, message: MESSAGES[error.code], retryWithManual: false };
  return { status: 503, code: 'CLOUD_SERVICE_UNAVAILABLE', message: 'Die Cloud-Verbindung ist momentan nicht verfügbar.', retryWithManual: false };
}
const invalid = (): never => { throw new CloudConnectionError('CLOUD_REQUEST_INVALID', 400); };
const actor = (req: Request) => {
  const owner = req.auth?.accountId;
  if (typeof owner !== 'string' || !owner) throw new CloudConnectionError('UNAUTHENTICATED', 401);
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
    throw new CloudConnectionError('CLOUD_REVISION_REQUIRED', 428);
  }
  return cloudRevision(Number(value.replaceAll('"', '')));
}
type Authenticate = (req: Request, res: Response, next: NextFunction) => unknown;
const defaultAuthenticate: Authenticate = async (req, res, next) => {
  const { requireAuth } = await import('../../../../platform/security/identity/middleware/requireAuth.js');
  return requireAuth(req, res, next);
};

/** Authentication is deliberately before parsing or any remote/client operation. */
export function createCloudConnectionsRouter(serviceValue?: CloudConnectionService, options: { authenticate?: Authenticate; administrator?: Authenticate } = {}) {
  const router = Router();
  let service = serviceValue;
  const current = () => service ??= createCloudConnectionService();
  router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer'); return next(); });
  router.use(options.authenticate ?? defaultAuthenticate);
  router.use((req, res, next) => {
    try { actor(req); return next(); }
    catch (error) { const result = safeError(error); return res.status(result.status).json({ error: { code: result.code, message: result.message, retryWithManual: false } }); }
  });
  const json = http.json({ limit: '16kb', inflate: false });
  const handle = (work: (req: Request, res: Response, owner: string) => Promise<unknown>, status = 200) => async (req: Request, res: Response) => {
    try { const result = await work(req, res, actor(req)); if (!res.headersSent) res.status(status).json(result); }
    catch (error) { const result = safeError(error); if (!res.headersSent) res.status(result.status).json({ error: { code: result.code, message: result.message, retryWithManual: result.retryWithManual, ...(result.code==='CLOUD_CONFIGURATION_REQUIRED'?{configurationRequired:true}:{}) } }); }
  };
  const canManage=(req:Request)=>{
    const permissions=Array.isArray(req.auth?.permissions)?req.auth.permissions:[];
    const roles=Array.isArray(req.auth?.roles)?req.auth.roles:[];
    return [...permissions,...roles].some(value=>['*','SYSTEM_ADMIN','SYSTEM.ADMIN','ADMIN'].includes(String(value).toUpperCase()));
  };
  const administrator:Authenticate=options.administrator??(async(req,res,next)=>{const {requirePermission}=await import('../../../../platform/security/identity/middleware/requirePermission.js');return requirePermission('SYSTEM_ADMIN')(req,res,next);});
  router.get('/', handle(async (req, _res, owner) => { query(req, []); return current().list(owner,canManage(req)); }));
  router.get('/providers',handle(async(req,_res,owner)=>{query(req,[]);return current().providers(owner,canManage(req));}));
  router.get('/providers/:provider/config',handle(async(req,_res,owner)=>{query(req,[]);await current().providers(owner);return current().configuration.status(cloudProvider(req.params.provider),canManage(req));}));
  router.put('/providers/:provider/config',administrator,json,handle(async(req,_res,owner)=>{
    query(req,[]);await current().providers(owner);const raw=req.get('If-Match');
    if(typeof raw!=='string'||!/^(?:"(?:0|[1-9][0-9]{0,14})"|0|[1-9][0-9]{0,14})$/.test(raw))throw new CloudConnectionError('CLOUD_REVISION_REQUIRED',428);
    return current().configuration.update(cloudProvider(req.params.provider),req.body,Number(raw.replaceAll('"','')));
  }));
  router.post('/oauth/start',json,handle(async(req,_res,owner)=>{query(req,[]);return current().start(owner,cloudConfigInput(req.body));}));
  router.post('/oauth/complete',json,handle(async(req,_res,owner)=>{query(req,[]);return current().complete(owner,req.body);},201));
  router.delete('/oauth/grants/:id',handle(async(req,_res,owner)=>{query(req,[]);noBody(req);return current().cancel(owner,String(req.params.id));}));
  router.patch('/:id', json, handle(async (req, _res, owner) => { query(req, []); return current().update(owner, String(req.params.id), cloudConfigInput(req.body), revision(req)); }));
  router.post('/:id/test', json, handle(async (req, _res, owner) => { query(req, []); body(req, []); return current().testSaved(owner, String(req.params.id)); }));
  router.delete('/:id', handle(async (req, _res, owner) => { query(req, []); noBody(req); return current().disconnect(owner, String(req.params.id), revision(req)); }));
  router.get('/:id/entries', handle(async (req, _res, owner) => { const q = query(req, ['path']); return current().listEntries(owner, String(req.params.id), q.path ?? ''); }));
  router.get('/:id/download', handle(async (req, res, owner) => {
    const q = query(req, ['path']), file = await current().download(owner, String(req.params.id), q.path);
    const name = encodeURIComponent(file.fileName).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    res.set('Content-Disposition', `attachment; filename="Cloud-Datei"; filename*=UTF-8''${name}`);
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
export const cloudConnectionsRouter = createCloudConnectionsRouter();

/** Public redirect relay: never exchanges codes or resolves an account/session. */
export const cloudOAuthCallbackRouter=Router();
cloudOAuthCallbackRouter.get('/callback/:provider',(req,res)=>{
  let provider:string;try{provider=cloudProvider(req.params.provider);}catch{return res.status(404).send('Nicht gefunden.');}
  const nonce=randomUUID();
  res.set('Cache-Control','no-store');res.set('Referrer-Policy','no-referrer');res.set('X-Content-Type-Options','nosniff');
  res.set('Content-Security-Policy',`default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`);
  res.type('text/html').send(`<!doctype html><html lang="de"><meta charset="utf-8"><title>Cloud-Anmeldung</title><p id="status">Die Anmeldung wird an Bonni zurückgegeben.</p><script nonce="${nonce}">
  (()=>{const p=new URLSearchParams(location.search),provider=${JSON.stringify(provider)};
    const single=k=>p.getAll(k).length===1?p.get(k):null,state=single('state'),code=single('code'),error=single('error');
    history.replaceState(null,'',location.pathname);
    if(!state||!/^[A-Za-z0-9_-]{43,128}$/.test(state)){document.getElementById('status').textContent='Öffne die Cloud-Anmeldung erneut in Bonni.';return;}
    const message={type:'bonni.cloud-oauth',provider,state};
    if(code&&code.length<=8192&&!/[\\u0000-\\u0020\\u007f]/u.test(code)&&!error)message.code=code;
    else message.error=error==='access_denied'?'access_denied':'oauth_error';
    let delivered=false;
    try{if(window.opener){window.opener.postMessage(message,location.origin);delivered=true;}}catch{}
    try{if(typeof BroadcastChannel==='function'){const channel=new BroadcastChannel('bonni.cloud-oauth:'+state);channel.postMessage(message);channel.close();delivered=true;}}catch{}
    if(delivered)window.close();else document.getElementById('status').textContent='Öffne die Cloud-Anmeldung erneut in Bonni.';
  })();</script></html>`);
});
