import { assertRestoreBootAllowedSync } from "../../../../scripts/backup/restore-launch-gate.mjs";
import { assertCoreRuntimeBindings } from "../../../system/integrity/core-integrity-bootstrap.js";
import http from '@bonni/core-http';

import { systemModulesRouter } from "../routes/index.js";
import { browserCors, createBrowserOriginGuard } from "../../../core/http/browser-origin.js";
import { applyHttpServerPolicy } from "../../../system/server/http-server-policy.js";

const port = Number(process.env.MODULE_MANAGER_PORT || 4201);

export function createModuleManagerServer() {
  assertCoreRuntimeBindings();
  assertRestoreBootAllowedSync();
  const app = http();
  app.set("helmet", { frameguard: false });
  app.use(createBrowserOriginGuard());
  app.use(browserCors);
  app.use(http.json({ limit: "25mb" }));

  app.get("/health", (_req, res) => res.json({ ok: true, service: "module-manager" }));
  app.use("/api/module-manager/modules", systemModulesRouter);

  return app;
}

if (process.argv[1]?.endsWith("module-manager-server.ts") || process.argv[1]?.endsWith("module-manager-server.js")) {
  applyHttpServerPolicy(createModuleManagerServer().listen(port, () => {
    console.log(`[module-manager] listening on ${port}`);
  }));
}
