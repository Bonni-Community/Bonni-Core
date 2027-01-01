import { getServerPrismaClient } from "../../../core/database/database.js";
import { env } from "../../../core/config/env.js";
import { nfcService } from "../nfc/index.js";
import { createIdentityService } from "./service.js";
import { assertAccountNotErasing } from "../../auth/users/erasure-write-barrier.js";
// The existing barrier checks all subject references, including Person IDs.
export const identityService = createIdentityService(getServerPrismaClient("core"), env.MASTER_KEY, { nfc: nfcService, assertPersonAvailable: assertAccountNotErasing });
export { createModuleIdentityRuntime } from "./module-runtime.js";
