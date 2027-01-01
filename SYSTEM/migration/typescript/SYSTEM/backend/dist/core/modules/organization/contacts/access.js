import { getVerifiedRequestIdentity } from "../../../../platform/auth/request-identity/request-identity-context.js";
import { ContactsError } from "./contracts.js";
/** Use the verified request, never a contact group, relation or submitted ID. */
export function assertContactsAccess(operation) {
    const identity = getVerifiedRequestIdentity();
    if (!identity)
        throw new ContactsError("UNAUTHORIZED", 401);
    if (!["MEMBER", "ADMIN"].includes(identity.type))
        throw new ContactsError("FORBIDDEN", 403);
    const admin = identity.roles.some(role => ["ADMIN", "SYSTEM_ADMIN", "SYSTEM.ADMIN"].includes(role.toUpperCase()));
    const permissions = identity.permissions.map(key => key.toLowerCase().replaceAll("_", "."));
    if (!admin && !permissions.includes("*") && !permissions.includes(`contacts.${operation}`)
        && !(operation === "read" && permissions.includes("contacts.write"))) {
        throw new ContactsError("FORBIDDEN", 403);
    }
    return identity;
}
