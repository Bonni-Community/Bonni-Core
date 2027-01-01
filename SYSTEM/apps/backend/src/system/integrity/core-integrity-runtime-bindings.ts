import { lstatSync } from "node:fs";
import path from "node:path";
import { ownCoreRoot } from "./core-integrity.js";

// Configuration/build tooling can import these path constraints without
// starting the runtime or requiring a not-yet-produced release signature.
const coreRoot = ownCoreRoot();
const FORBIDDEN_PRISMA_ENGINE_PATHS = Object.freeze([
  "PRISMA_QUERY_ENGINE_LIBRARY",
  "PRISMA_QUERY_ENGINE_BINARY",
  "PRISMA_SCHEMA_ENGINE_BINARY",
  "PRISMA_MIGRATION_ENGINE_BINARY",
] as const);

function invalidBinding(detail: string): never {
  throw new Error(`CORE_INTEGRITY_RUNTIME_BINDING_INVALID:${detail}`);
}

function assertProgramRoot(value: string | undefined, name: string): void {
  if (value === undefined) return;
  if (!value || value.includes("\0") || path.resolve(value) !== coreRoot) {
    invalidBinding(name);
  }
}

function assertUnredirectedDirectory(directory: string): void {
  const relative = path.relative(coreRoot, directory);
  if (relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
    invalidBinding("frontend-outside-core");
  }
  let current = coreRoot;
  for (const part of ["", ...relative.split(path.sep).filter(Boolean)]) {
    if (part) current = path.join(current, part);
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      invalidBinding("frontend-directory-missing");
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      invalidBinding("frontend-directory-redirected");
    }
  }
}

export type CoreRuntimeBindings = Readonly<{
  coreRoot: string;
  systemFrontendRoot: string;
}>;

/** Bind executable Core paths without loading configuration or application code. */
export function assertCoreRuntimeBindings(environment: NodeJS.ProcessEnv = process.env): CoreRuntimeBindings {
  for (const name of FORBIDDEN_PRISMA_ENGINE_PATHS) {
    // Explicit overrides can load executable engines outside signed deps.
    // Reject even an empty value rather than adopting Prisma's fallback rules.
    if (Object.hasOwn(environment, name)) invalidBinding(name);
  }
  assertProgramRoot(environment.BONNI_PROGRAM_ROOT, "BONNI_PROGRAM_ROOT");
  assertProgramRoot(environment.BONNI_PROJECT_ROOT, "BONNI_PROJECT_ROOT");

  const publicRoot = path.join(coreRoot, "apps", "backend", "public");
  const stagedFrontend = path.join(publicRoot, "system");
  const builtFrontend = path.join(coreRoot, "apps", "frontend", "dist");
  const configured = environment.FRONTEND_DIST_ROOT;
  if (configured !== undefined && (!configured || configured.includes("\0"))) {
    invalidBinding("FRONTEND_DIST_ROOT");
  }
  const selected = configured === undefined ? publicRoot : path.resolve(configured);
  const systemFrontendRoot = selected === publicRoot ? stagedFrontend : selected;
  if (systemFrontendRoot !== stagedFrontend && systemFrontendRoot !== builtFrontend) {
    invalidBinding("FRONTEND_DIST_ROOT");
  }

  // These identify executable Core files; mutable product/module/data paths
  // remain independent. Avoid a legacy cwd-derived default for this identity.
  environment.BONNI_PROGRAM_ROOT ??= coreRoot;
  environment.BONNI_PROJECT_ROOT ??= coreRoot;
  return Object.freeze({ coreRoot, systemFrontendRoot });
}

/** Recheck the actual served frontend after dotenv/configuration and at mount. */
export function assertCoreFrontendRoot(environment: NodeJS.ProcessEnv = process.env): CoreRuntimeBindings {
  const bindings = assertCoreRuntimeBindings(environment);
  assertUnredirectedDirectory(bindings.systemFrontendRoot);
  return bindings;
}
