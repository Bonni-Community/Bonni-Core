import { identityService } from "./index.js";
import { createIdentitiesManagementRouter } from "./http.js";
import { IdentityError } from "./service.js";
import { getVerifiedRequestIdentity } from "../../auth/request-identity/request-identity-context.js";
import { withErasureWriteLock } from "../../auth/users/erasure-write-barrier.js";
export const identitiesManagementRouter = createIdentitiesManagementRouter(identityService, () => {
    const actor = getVerifiedRequestIdentity();
    if (!actor)
        throw new IdentityError("IDENTITY_UNAUTHENTICATED", 401);
    return actor;
}, withErasureWriteLock);
