import { Router } from '@bonni/core-http';
import { z } from "zod";
import { requireAuth } from "../../../../platform/security/identity/middleware/requireAuth.js";
import { contactsService } from "./index.js";
import { ContactsError, parseInput } from "./contracts.js";
import { ContactCsvError } from "./csv.js";

export const contactsRouter = Router();
contactsRouter.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
contactsRouter.use(requireAuth);
const handle = (work: (req: any) => Promise<unknown>) => async (req: any, res: any) => {
  try { res.json(await work(req)); }
  catch (error) {
    if (!(error instanceof ContactsError) && !(error instanceof ContactCsvError)) console.error("Contacts request failed", error);
    res.status(error instanceof ContactsError ? error.statusCode : error instanceof ContactCsvError ? 400 : 503).json({ code: error instanceof ContactsError || error instanceof ContactCsvError ? error.code : "CONTACTS_UNAVAILABLE" });
  }
};
const id = (value: unknown) => parseInput(z.uuid(), value);
const version = z.number().int().nonnegative();
contactsRouter.get("/groups", handle(() => contactsService.groups()));
contactsRouter.post("/csv/preview", handle(req => contactsService.previewCsv(req.body)));
contactsRouter.post("/csv/import", handle(req => contactsService.importCsv(req.body)));
contactsRouter.post("/groups", handle(req => contactsService.createGroup(req.body)));
contactsRouter.put("/groups/:id/template", handle(req => {
  const input = parseInput(z.object({ expectedRevision: version, fields: z.unknown() }).strict(), req.body);
  return contactsService.updateTemplate(id(req.params.id), input.expectedRevision, input.fields);
}));
contactsRouter.post("/import-people", handle(req => {
  const input = parseInput(z.object({ cursor: z.string().min(1).max(100).optional() }).strict(), req.body);
  return contactsService.importPeople(input.cursor);
}));
contactsRouter.get("/", handle(req => {
  const input = parseInput(z.object({ query: z.string().max(160).optional(), cursor: z.uuid().optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).strict(), req.query);
  return contactsService.list(input);
}));
contactsRouter.post("/", handle(req => contactsService.save(null, req.body)));
contactsRouter.get("/:id", handle(req => contactsService.read(id(req.params.id))));
contactsRouter.put("/:id", handle(req => contactsService.save(id(req.params.id), req.body)));
contactsRouter.get("/:id/deletion", handle(req => contactsService.deletionInfo(id(req.params.id))));
contactsRouter.delete("/:id", handle(req => {
  const input = parseInput(z.object({ expectedRevision: version, expectedGroupRevision: version }).strict(), req.body);
  return contactsService.remove(id(req.params.id), input.expectedRevision, input.expectedGroupRevision);
}));
