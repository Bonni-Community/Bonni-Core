import http, { Router, type Request, type Response, type NextFunction } from '@bonni/core-http';
import { FileReferenceError, referenceActorId } from './file-reference-repository.js';
import { createPersonalFileReferenceService } from './file-reference-service.js';

type Service = Pick<ReturnType<typeof createPersonalFileReferenceService>, 'copy'>;
export function createPersonalFileReferencesRouter(serviceValue?: Service, options: {
  authenticate?: (req: Request, res: Response, next: NextFunction) => unknown;
} = {}) {
  const router = Router();
  let service = serviceValue;
  router.use(options.authenticate ?? (async (req, res, next) => {
    const { requireAuth } = await import('../../../../platform/security/identity/middleware/requireAuth.js');
    return requireAuth(req, res, next);
  }));
  // Runs before parsing JSON, including when a standalone router is mounted.
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    try { referenceActorId(req.auth?.accountId); return next(); }
    catch { const error = new FileReferenceError('FILE_REFERENCE_AUTH_REQUIRED'); return res.status(error.statusCode).json({ error: { code: error.code, message: error.message } }); }
  });
  router.post('/', http.json({ limit: '16kb', inflate: false }), async (req, res) => {
    try {
      if (Object.keys(req.query ?? {}).length) throw new FileReferenceError('FILE_REFERENCE_REQUEST_INVALID');
      const result = await (service ??= createPersonalFileReferenceService()).copy(referenceActorId(req.auth?.accountId), req.body);
      return res.status(201).json(result);
    } catch (error) {
      const safe = error instanceof FileReferenceError ? error : new FileReferenceError('FILE_REFERENCE_OPERATION_FAILED');
      return res.status(safe.statusCode).json({ error: { code: safe.code, message: safe.message } });
    }
  });
  return router;
}
export const personalFileReferencesRouter = createPersonalFileReferencesRouter();
