import { operationReportRouter } from "../../core/logger/operation-report.routes.js";
import type { HttpSurface } from '@bonni/core-http';
import { presenceBridgeRouter } from "../../platform/security/presence/routes.js";
import { contactsRouter } from "../../core/modules/organization/contacts/routes.js";

import { clientLogRouter } from "../../core/logger/clientLog.routes.js";
import {
  publicBrandingRouter,
  publicBrandingSnapshotRouter,
} from "../../core/branding/index.js";
import {
  mediaFilesRouter,
  resolveMediaPublicBasePath,
} from "../../core/media/index.js";
import { notificationRouter } from "../../platform/notifications/index.js";
import { terminalRouter } from "../../platform/terminals/index.js";
import { timecapsuleRouter } from "../../platform/timecapsule/index.js";
import { systemUsersRouter } from "../../platform/auth/users/index.js";
import { updateRouter } from "../../platform/module-manager/update/index.js";
import { twoFactorRouter } from "../../platform/security/two-factor/index.js";
import { accountRecoveryRouter } from "../../platform/security/account-recovery/index.js";
import { runtimeControlRouter } from "../runtime/runtime-control.routes.js";
import { runContainerRouter } from "../runtime/run-container/index.js";
import { healthRouter } from "./health.routes.js";
import { lazySystemRouter } from "./lazySystemRouter.js";
import { oidcRouter } from "./oidc.routes.js";
import { runtimeRouter } from "./runtime.routes.js";
import { systemRouter } from "./system.routes.js";

/**
 * Bonni-Core-only route registration.
 *
 * Konkrete Apps, Add-ons und Plug-ins werden nicht hart importiert. Sie kommen
 * später über module-manager Manifest, Installation und Registry dazu.
 */
export function registerCoreRoutes(app: HttpSurface) {
  app.use("/api/health", healthRouter);
  app.use("/api/contacts", contactsRouter);
  app.use("/api/bridge/presence", presenceBridgeRouter);
  registerPublicBrandingReadRoutes(app);
  app.use(resolveMediaPublicBasePath(), mediaFilesRouter);
  app.use("/api/terminals", terminalRouter);
  app.use("/api/notifications", notificationRouter);
  app.use("/api/security/2fa", twoFactorRouter);
  app.use("/api/security/account-recovery", accountRecoveryRouter);
  app.use("/api/timecapsule", timecapsuleRouter);
  app.use("/api/system", systemRouter);
  app.use("/api/runtime", runtimeRouter);
  app.use("/api/run-container", runContainerRouter);
  app.use("/api/oidc", oidcRouter);
  app.use("/api/debug", operationReportRouter);
  app.use("/api/debug", clientLogRouter);
  app.use("/api/update", updateRouter);
  app.use("/api/internal/runtime", runtimeControlRouter);
  app.use("/api/system/user", systemUsersRouter);
  app.use("/api/system", lazySystemRouter);
}

/** Public GET-only surface shared by Active, Local and Emergency. */
export function registerPublicBrandingReadRoutes(
  app: HttpSurface,
  routes: {
    branding?: typeof publicBrandingRouter;
  } = {},
) {
  // Public by design: the login screen needs the sanitized branding snapshot
  // before an account can authenticate. Mutations remain below /api/system.
  app.use("/api/branding", routes.branding || publicBrandingRouter);
}

/** Local/Emergency never consult LOCAL_DATABASE_URL for organization branding. */
export function registerSnapshotBrandingReadRoutes(app: HttpSurface) {
  registerPublicBrandingReadRoutes(app, {
    branding: publicBrandingSnapshotRouter,
  });
}
