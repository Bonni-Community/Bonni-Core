import { getTransportRequestId } from '@bonni/core-http';
import type { Request, Response, NextFunction } from '@bonni/core-http';
import { logger } from "./logger.js";
import { safeLogPath, safeRequestId } from "./http-log-context.js";
import { recordRoutineHttpDiagnostic, validDiagnosticId } from "./diagnostic-journal.js";
import { withDiagnosticRequest } from "./diagnostic-context.js";

function isRoutineStatusRequest(originalUrl: string) {
  const [pathname, query] = originalUrl.split("?", 2);
  const route = pathname.toLowerCase().replace(/\/$/u, "");
  if (/^\/api\/system(?:\/system)?\/diagnostics\/logs$/u.test(route)) {
    const download = new URLSearchParams(query).get("download");
    return download !== "1" && download !== "true";
  }
  return /^\/api\/(?:health(?:\/(?:live|ready))?|runtime(?:\/ready)?|system\/runtime\/ready|update\/apps\/check-status|system(?:\/system)?\/(?:update-center|diagnostics\/(?:live|logins)|monitoring\/resources))$/u.test(route);
}

export function requestLogger(req: Request, res: Response, next: NextFunction) {
  const requestId = getTransportRequestId(req) || safeRequestId();
  const startedAt = Date.now();
  const legacyApp = /^\/api\/apps\/(stueberlapp|kontorapp|hocketapp|messenger|messengerapp|bonnimessenger|meetapp)(?:[/?]|$)/.exec(req.originalUrl)?.[1];
  const context = {
    requestId, method: req.method,
    moduleId: legacyApp ? `app.${legacyApp}` : undefined,
    operationId: validDiagnosticId(req.header("x-bonni-operation-id")) ? req.header("x-bonni-operation-id") : undefined,
    get path() { return safeLogPath(req.route?.path); },
  };

  res.setHeader("Request-Id", requestId);
  res.setHeader("X-Request-Id", requestId);

  res.on("finish", () => {
    if (req.method === "GET" && res.statusCode === 200 && !context.operationId && isRoutineStatusRequest(req.originalUrl)) {
      recordRoutineHttpDiagnostic();
      return;
    }

    logger.info("HTTP request", {
      module: "http",
      moduleId: context.moduleId,
      requestId,
      method: req.method,
      path: safeLogPath(req.route?.path),
      statusCode: res.statusCode,
      durationMs: Date.now() - startedAt,
    });
  });

  withDiagnosticRequest(context, next);
}
