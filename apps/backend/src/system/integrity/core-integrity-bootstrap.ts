import { ownCoreRoot, verifyCoreIntegritySync } from "./core-integrity.js";
import { assertCoreRuntimeBindings } from "./core-integrity-runtime-bindings.js";

export { assertCoreFrontendRoot, assertCoreRuntimeBindings } from "./core-integrity-runtime-bindings.js";
export type { CoreRuntimeBindings } from "./core-integrity-runtime-bindings.js";

// Keep this module synchronous and dependent only on the built-in verifier.
// Entry points import it before dotenv, database, application or addon modules.
// Node caches the module only after successful evaluation; a failed check never
// creates an accepted runtime or a replacement reference manifest.
const coreRoot = ownCoreRoot();
export const CORE_INTEGRITY_RECEIPT = Object.freeze(verifyCoreIntegritySync(coreRoot));

assertCoreRuntimeBindings();
