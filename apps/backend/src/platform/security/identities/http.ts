import { Router } from '@bonni/core-http';
import { z } from "zod";
import { IdentityError, type IdentityService, type IdentityActor } from "./service.js";

// Mounted after authentication and requireUserManager. App operators use the
// manifest-bound runtime port rather than these administration endpoints.
export function createIdentitiesManagementRouter(service: IdentityService, readActor: () => IdentityActor, withWrite: <T>(work: () => Promise<T>) => Promise<T>) {
const identitiesManagementRouter = Router();
const personInput = z.object({ displayName: z.string().trim().min(1).max(160) }).strict();
const issueInput = z.object({ label: z.string().trim().min(1).max(80), expiresAt: z.string().max(80).nullable().optional() }).strict();
const identifyInput = z.object({ code: z.string().min(1).max(200) }).strict();
const emptyInput = z.object({}).strict();
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (!result.success) throw new IdentityError("IDENTITY_INPUT_INVALID");
  return result.data;
};
const handle = (work: (req: any) => Promise<unknown>, write = false) => async (req: any, res: any) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  try { res.json(await (write ? withWrite(() => work(req)) : work(req))); }
  catch (error: any) {
    const known = error instanceof IdentityError;
    const erased = error?.code === "ERASURE_SUBJECT_FROZEN";
    res.status(known ? error.statusCode : erased ? 423 : 503).json({ code: known || erased ? error.code : "IDENTITY_SERVICE_UNAVAILABLE" });
  }
};
identitiesManagementRouter.get("/", handle(req => service.listPeople({ query: req.query.q, after: req.query.after }, readActor())));
identitiesManagementRouter.post("/", handle(req => service.createPerson(parse(personInput, req.body), readActor(), parse(z.string().uuid(), req.header("Idempotency-Key"))), true));
identitiesManagementRouter.post("/identify", handle(req => service.identify(parse(identifyInput, req.body).code, readActor()), true));
identitiesManagementRouter.get("/:identityId", handle(req => service.get(req.params.identityId, readActor())));
identitiesManagementRouter.get("/:identityId/codes", handle(req => service.listCodes(req.params.identityId, readActor())));
identitiesManagementRouter.post("/:identityId/codes", handle(req => service.issueCode(req.params.identityId, parse(issueInput, req.body), readActor()), true));
identitiesManagementRouter.post("/:identityId/codes/:codeId/display", handle(req => {
  parse(emptyInput, req.body);
  return service.displayCode(req.params.identityId, req.params.codeId, readActor());
}, true));
identitiesManagementRouter.post("/:identityId/codes/:codeId/revoke", handle(req => {
  parse(emptyInput, req.body);
  return service.revokeCode(req.params.identityId, req.params.codeId, readActor());
}, true));

return identitiesManagementRouter;
}
