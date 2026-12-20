import { getServerPrismaClient } from "../../../database/database.js";
import { ContactsService } from "./service.js";
export { ContactsService } from "./service.js";
export { ContactsError, CONTACTS_CONTRACT_VERSION } from "./contracts.js";
export const contactsService = new ContactsService(getServerPrismaClient("core"));

/** Apps declare core.contacts and use the same verified user permissions. */
export function createModuleContactsRuntime() {
  return Object.freeze({
    contractVersion: "bonni.contacts/v1",
    groups: () => contactsService.groups(),
    list: (options?: Parameters<ContactsService["list"]>[0]) => contactsService.list(options),
    read: (id: string) => contactsService.read(id),
    create: (input: unknown) => contactsService.save(null, input),
    update: (id: string, input: unknown) => contactsService.save(id, input),
    previewCsv: (input: unknown) => contactsService.previewCsv(input),
    importCsv: (input: unknown) => contactsService.importCsv(input),
  });
}
