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
        list: (options) => contactsService.list(options),
        read: (id) => contactsService.read(id),
        create: (input) => contactsService.save(null, input),
        update: (id, input) => contactsService.save(id, input),
        previewCsv: (input) => contactsService.previewCsv(input),
        importCsv: (input) => contactsService.importCsv(input),
    });
}
