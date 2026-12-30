import http, { type HttpSurface, type RequestHandler } from '@bonni/core-http';
import { existsSync } from "node:fs";
import path from "node:path";

import { listModuleManifests } from "../manifests/index.js";
import { resolveBonniProjectRoot } from "../project-root.js";
import { findInstalledModule } from "../registry/index.js";
import { registerPublicModuleAssetMount } from "../../../core/http/browser-origin.js";
import { authorizeModuleInstallation } from '../security/module-execution-policy.js';
import { prepareFirstPartyExecutionImage } from '../security/first-party-execution-image.js';
import { getModuleFrontendState, moduleFrontendStateMatches, subscribeModuleFrontendRevocation, type ModuleFrontendState } from '../external-runtime/frontend-state.js';
import { assertExternalFrontendPolicy, setExternalFrontendResourceHeaders } from './external-frontend-policy.js';

async function isModuleEnabled(key: string) {
  const installed = await findInstalledModule(key);
  return Boolean(installed?.enabled);
}

function isHashedBuildAssetRequest(requestPath: string) {
  const normalized = path.posix.normalize(`/${String(requestPath || "")}`);
  return (
    normalized.startsWith("/assets/")
    && !normalized.includes("..")
    && /^\/assets\/[a-z0-9/_.-]+$/i.test(normalized)
  );
}

export function setFrontendResourceHeaders(res: http.Response, opaqueExtension = false, localProcessing = false, matrixClient = false) {
  // Das Modul-iframe besitzt absichtlich eine undurchsichtige Origin. Seine
  // unveraenderlichen Build-Dateien muessen deshalb explizit als oeffentliche
  // Ressourcen markiert werden. API-, Auth- und Nutzdaten sind davon nicht
  // betroffen und bleiben durch Core geschuetzt.
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  // The explicitly bundled Matrix client connects directly to the homeserver
  // selected by its user. All remaining Core framing and script rules apply.
  if (matrixClient) {
    const policy = res.getHeader("Content-Security-Policy");
    if (typeof policy === "string") {
      res.setHeader("Content-Security-Policy", policy.split(";")
        .filter(directive => !/^\s*(?:worker-src|connect-src)(?:\s|$)/i.test(directive))
        .map(directive => /^\s*script-src\s/i.test(directive) ? directive + " 'wasm-unsafe-eval'" : directive)
        .concat(["worker-src 'self' blob:", "connect-src 'self' https: http://localhost:* http://127.0.0.1:* http://[::1]:*"]).join(";"));
    }
  }
  // Gourmet is nested inside the opaque Stüberl frame. CSP 'self' cannot
  // describe that opaque ancestor. Keep the remaining policy and all API
  // guards; only this declared extension's static UI needs the exception.
  if (opaqueExtension || localProcessing) {
    const policy = res.getHeader("Content-Security-Policy");
    if (typeof policy === "string") {
      res.setHeader("Content-Security-Policy", policy.split(";")
        .filter(directive => !/^\s*(?:worker-src|connect-src)(?:\s|$)/i.test(directive) && !(opaqueExtension && /^\s*frame-ancestors(?:\s|$)/i.test(directive)))
        .map(directive=>/^\s*script-src\s/i.test(directive)?directive+" 'wasm-unsafe-eval'":directive)
        .concat(["worker-src 'self' blob:","connect-src 'self' blob:"]).join(";"));
    }
  }
}

function safeMountPath(value: unknown, moduleKey: string) {
  const configured = String(value || "").trim();
  if (/^\/[a-z0-9/_-]+$/i.test(configured) && !configured.includes("..")) {
    return configured.replace(/\/$/, "");
  }

  const slug = moduleKey
    .toLowerCase()
    .replace(/^app\./, "")
    .replace(/[^a-z0-9_-]+/g, "-");

  return `/feature-modules/${slug}`;
}

function safePublicEntry(value: unknown) {
  const configured = String(value || "").trim().replace(/\/$/, "");
  if (!configured || !/^\/[a-z0-9/_-]+$/i.test(configured) || configured.includes("..")) {
    return null;
  }
  if (configured === "/api" || configured.startsWith("/api/")) return null;
  return configured;
}

function safeModuleRoute(value: unknown) {
  const configured = String(value || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,127}$/i.test(configured)) return null;
  return configured;
}

function resolvePublicRoot(packageRoot: string, configuredRoot: unknown) {
  const relativeRoot = String(configuredRoot || "frontend/dist").trim();
  if (!relativeRoot || path.isAbsolute(relativeRoot)) return null;

  const resolved = path.resolve(packageRoot, relativeRoot);
  const relative = path.relative(packageRoot, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;

  return resolved;
}

/**
 * Serves every enabled app from its own build directory. The Core frontend
 * never imports app source code; an installed app is addressed exclusively
 * through its manifest and can therefore be added or removed independently.
 */
export async function registerModuleFrontends(app: HttpSurface) {
  const root = resolveBonniProjectRoot();
  const manifests = await listModuleManifests();

  for (const manifest of manifests) {
    const frontend = manifest?.frontend;
    const sourcePath = manifest?.sourcePath;
    if (!frontend || !sourcePath) continue;
    let authorization;
    try { authorization = await authorizeModuleInstallation(manifest, root); }
    catch { continue; }
    if (authorization.execution === 'external-isolated') {
      let policy;
      try { policy = assertExternalFrontendPolicy(manifest); } catch { continue; }
      if (!policy) continue;
      const activePolicy = policy;
      registerPublicModuleAssetMount(app, activePolicy.mountPath);
      const staticServers = new WeakMap<ModuleFrontendState, RequestHandler>();
      app.use(activePolicy.mountPath, async (req, res, next) => {
        try {
          const state = getModuleFrontendState(manifest.key);
          if (!moduleFrontendStateMatches(state, manifest) || state.execution !== 'external-isolated' || !state.snapshotRoot) return next();
          if (!await isModuleEnabled(manifest.key) || getModuleFrontendState(manifest.key) !== state) return next();
          const publicRoot = resolvePublicRoot(state.snapshotRoot, activePolicy.publicRoot);
          if (!publicRoot || !existsSync(path.join(publicRoot, 'index.html'))) return res.status(503).json({ error: 'MODULE_FRONTEND_BUILD_MISSING' });
          let blocked = false;
          const unsubscribe = subscribeModuleFrontendRevocation(state, () => { blocked = true; res.destroy(); });
          res.once('close', unsubscribe); res.once('finish', unsubscribe);
          if (blocked || getModuleFrontendState(manifest.key) !== state) return;
          let serve = staticServers.get(state);
          if (!serve) {
            serve = http.static(publicRoot, { index: 'index.html', etag: false, lastModified: false, cacheControl: false,
              setHeaders(response) {
                if (getModuleFrontendState(manifest.key) !== state) throw new Error('MODULE_FRONTEND_INACTIVE');
                setExternalFrontendResourceHeaders(response);
              },
            });
            staticServers.set(state, serve);
          }
          setExternalFrontendResourceHeaders(res);
          serve(req, res, next);
        } catch (error) { if (!res.destroyed) next(error); }
      });
      continue;
    }
    const extensionTarget = manifest.metadata?.extensionTarget as Record<string, unknown> | undefined;
    const opaqueExtension = manifest.key === "addon.gourmet" && manifest.kind === "addon"
      && extensionTarget?.moduleKey === "app.stueberlapp"
      && frontend?.transport === "opaque-rpc-v1";

    const matrixClient = manifest.key === "addon.messenger" && manifest.kind === "addon";

    if (!frontend || !sourcePath || frontend.integration !== "iframe") continue;

    let packageRoot: string;
    try { packageRoot = (await prepareFirstPartyExecutionImage(authorization)).packageRoot; }
    catch { continue; }

    const publicRoot = resolvePublicRoot(packageRoot, frontend.publicRoot);
    if (!publicRoot) continue;

    const assetsOnly = !frontend.entry && !frontend.runtimeEntry && !frontend.route;
    const indexFile = path.join(publicRoot, "index.html");
    if (!assetsOnly && !existsSync(indexFile)) {
      console.warn("[module-manager] Frontend build missing", {
        module: manifest.key,
        expected: publicRoot,
      });
    }

    const mountPath = safeMountPath(frontend.mountPath, manifest.key);
    if (!/^\/api(?:\/|$)/i.test(mountPath)) registerPublicModuleAssetMount(app, mountPath);
    const serveStaticFrontend = http.static(publicRoot, {
      index: assetsOnly ? false : "index.html",
      // App-Builds werden separat aktualisiert. Nach einer frueheren
      // JSON-Fehlantwort darf der Browser diese URL nicht mit 304 weiter aus
      // seinem fehlerhaften Cache bedienen.
      etag: false,
      lastModified: false,
      cacheControl: false,
      setHeaders(response) {
        response.setHeader("Cache-Control", "no-store");
        setFrontendResourceHeaders(response, opaqueExtension, frontend.localProcessing === true, matrixClient);
      },
    });

    // Die Route wird für jedes entdeckte Manifest registriert. Ob die App
    // aktuell aktiviert ist und ob ihr Build inzwischen vorhanden ist, wird
    // pro Request geprüft. Dadurch funktionieren Aktivierung und ein späterer
    // lokaler Build ohne einen weiteren Backend-Neustart.
    app.use(mountPath, async (req, res, next) => {
      try {
        const buildAsset = isHashedBuildAssetRequest(req.path);

        // index.html und sonstige App-Einstiege bleiben an den aktivierten
        // Modulstatus gebunden. Gehashte JS-/CSS-/Bilddateien enthalten keine
        // Sitzung oder Benutzerdaten und duerfen unmittelbar nach der
        // Aktivierung geladen werden. So kann ein kurz zuvor gelesener Status
        // niemals JSON an eine JavaScript-URL liefern.
        if (!buildAsset) {
          const state = getModuleFrontendState(manifest.key);
          if (!moduleFrontendStateMatches(state, manifest) || state.execution !== 'first-party') return next();
          if (!await isModuleEnabled(manifest.key) || getModuleFrontendState(manifest.key) !== state) return next();
        }

        if (!assetsOnly && !existsSync(indexFile)) {
          res.status(503).json({
            error: "MODULE_FRONTEND_BUILD_MISSING",
            message: `Frontend build missing for ${manifest.key}`,
          });
          return;
        }

        setFrontendResourceHeaders(res, opaqueExtension, frontend.localProcessing === true, matrixClient);
        serveStaticFrontend(req, res, next);
      } catch (error) {
        next(error);
      }
    });

    const publicEntry = safePublicEntry(frontend.publicEntry);
    if (publicEntry) {
      const sendPublicEntry = async (
        _req: http.Request,
        res: http.Response,
        next: http.NextFunction,
      ) => {
        try {
          const state = getModuleFrontendState(manifest.key);
          if (!moduleFrontendStateMatches(state, manifest) || state.execution !== 'first-party') return next();
          if (!await isModuleEnabled(manifest.key)) {
            next();
            return;
          }
          if (getModuleFrontendState(manifest.key) !== state) return next();
          if (!assetsOnly && !existsSync(indexFile)) {
            res.status(503).json({
              error: "MODULE_FRONTEND_BUILD_MISSING",
              message: `Frontend build missing for ${manifest.key}`,
            });
            return;
          }
          setFrontendResourceHeaders(res);
          res.sendFile(indexFile);
        } catch (error) {
          next(error);
        }
      };
      app.get(publicEntry, sendPublicEntry);
      app.get(`${publicEntry}/join/:inviteCode`, sendPublicEntry);
      app.get(`${publicEntry}/poll/:inviteCode`, sendPublicEntry);
    }

    const memberEntry = safePublicEntry(frontend.memberEntry);
    const memberRoute = safeModuleRoute(frontend.route);
    if (memberEntry && memberRoute && memberEntry !== publicEntry) {
      app.get(memberEntry, async (_req, res, next) => {
        try {
          const state = getModuleFrontendState(manifest.key);
          if (!moduleFrontendStateMatches(state, manifest) || state.execution !== 'first-party') return next();
          if (!await isModuleEnabled(manifest.key)) {
            next();
            return;
          }
          if (getModuleFrontendState(manifest.key) !== state) return next();

          // Die lesbare Member-Adresse ist nur ein sicherer Einstieg in den
          // Core. Login, Rechteprüfung und App-Transport verbleiben dadurch
          // vollständig in Bonni Core; das App-Frontend wird hier nie direkt
          // als angemeldete Oberfläche ausgeliefert.
          res.redirect(302, `/#${encodeURIComponent(memberRoute)}`);
        } catch (error) {
          next(error);
        }
      });
    }
  }
}
