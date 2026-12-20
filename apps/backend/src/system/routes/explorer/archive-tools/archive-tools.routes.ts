import { Router,type Request,type Response,type NextFunction } from '@bonni/core-http';
import { createArchiveToolsService,archiveToolsError,ArchiveToolsError,type ArchiveToolsService } from './archive-tools.service.js';
type Authenticate=(req:Request,res:Response,next:NextFunction)=>unknown;
const authenticate:Authenticate=async(req,res,next)=>{const {requireAuth}=await import('../../../../platform/security/identity/middleware/requireAuth.js');return requireAuth(req,res,next);};
const respond=(res:Response,error:unknown)=>{const problem=archiveToolsError(error);return res.status(problem.statusCode).json({error:{code:problem.code,message:problem.message}});};
/** Mounted at /workspace; file content only crosses a checked internal provider bridge. */
export function createArchiveToolsRouter(serviceValue?:ArchiveToolsService,options:{authenticate?:Authenticate}={}){
  const router=Router();let service=serviceValue;
  router.use((req,res,next)=>{
    // This sibling router must leave unrelated explorer routes untouched.
    if(req.path==='/archive-tools'||/^\/files\/[^/]+\/archive(?:\/extract)?\/?$/u.test(req.path)){
      res.set('Cache-Control','no-store');res.set('Referrer-Policy','no-referrer');
      return (options.authenticate??authenticate)(req,res,error=>{
        if(error)return next(error);
        if(typeof req.auth?.accountId!=='string'||!req.auth.accountId)return respond(res,new ArchiveToolsError('UNAUTHENTICATED',401));
        return next();
      });
    }
    return next();
  });
  const query=(req:Request)=>{if(Object.keys(req.query??{}).length)throw new ArchiveToolsError('ARCHIVE_TOOLS_INPUT_INVALID',400);};
  const readable=(req:Request)=>{query(req);if(req.body!==undefined&&req.body!==null||Number(req.get('content-length')??0)>0||req.get('transfer-encoding'))throw new ArchiveToolsError('ARCHIVE_TOOLS_INPUT_INVALID',400);};
  router.get('/archive-tools',async(req,res)=>{try{readable(req);service??=createArchiveToolsService();return res.json(await service.capability(req.auth.accountId));}catch(error){return respond(res,error);}});
  router.get('/files/:fileId/archive',async(req,res)=>{try{readable(req);service??=createArchiveToolsService();return res.json(await service.inspect(req.auth.accountId,req.params.fileId));}catch(error){return respond(res,error);}});
  router.post('/files/:fileId/archive/extract',async(req,res)=>{try{query(req);service??=createArchiveToolsService();return res.json(await service.extract(req.auth.accountId,req.params.fileId,req.body));}catch(error){return respond(res,error);}});
  return router;
}
export const archiveToolsRouter=createArchiveToolsRouter();
