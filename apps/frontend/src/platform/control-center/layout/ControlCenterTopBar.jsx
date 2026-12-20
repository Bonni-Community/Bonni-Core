import { useEffect, useMemo, useState } from "react";

import {
  checkCoreUpdate,
  checkLocalSourceUpdate,
  fetchCoreUpdateStatus,
  prepareCoreUpdate,
} from "../../../system/api/coreUpdateApi.js";
import { BONNI_CORE_VERSION } from "../../../system/version.js";
import ControlIcon from "./ControlIcon";
import { checkNotice } from "../update/updateCheck.ts";
import CoreUpdatePopover from "../update/CoreUpdatePopover.jsx";
import {
  formatBonniCoreVersion,
  normalizeUpdateActionError,
  UPDATE_ACTION_ERROR_STORAGE_KEY,
} from "../update/localUpdatePresentation.js";


function toNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function formatBackendUptime(totalSeconds) {
  const seconds = Math.max(0, Math.floor(toNumber(totalSeconds, 0)));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);

  if (days > 0) {
    return `${days} ${days === 1 ? "Tag" : "Tage"} ${hours} ${hours === 1 ? "Stunde" : "Stunden"}`;
  }

  if (hours > 0) {
    return `${hours} ${hours === 1 ? "Stunde" : "Stunden"} ${minutes} ${minutes === 1 ? "Minute" : "Minuten"}`;
  }

  if (minutes > 0) {
    return `${minutes} ${minutes === 1 ? "Minute" : "Minuten"}`;
  }

  return "unter 1 Minute";
}

const LOCAL_SOURCE_ATTENTION_STATES = new Set([
  "available",
  "ready",
  "queued",
  "checking",
  "validating",
  "backing-up",
  "maintenance",
  "stopping",
  "applying",
  "setting-up",
  "restarting",
  "health-check",
  "in-progress",
  "installing",
  "running",
  "failed",
  "invalid",
  "id-collision",
  "multiple-packages",
  "recovery-required",
]);

function readStoredUpdateError() {
  try {
    const raw = window.sessionStorage.getItem(UPDATE_ACTION_ERROR_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function storeUpdateError(error) {
  try {
    if (error) {
      window.sessionStorage.setItem(UPDATE_ACTION_ERROR_STORAGE_KEY, JSON.stringify(error));
    } else {
      window.sessionStorage.removeItem(UPDATE_ACTION_ERROR_STORAGE_KEY);
    }
  } catch {
    // Die Statusanzeige bleibt auch ohne verfügbaren Sitzungsspeicher nutzbar.
  }
}

function hasLocalSourceUpdateAttention(localSourceUpdate) {
  return Boolean(localSourceUpdate?.updateAvailable)
    || LOCAL_SOURCE_ATTENTION_STATES.has(String(localSourceUpdate?.state || "").toLowerCase())
    || LOCAL_SOURCE_ATTENTION_STATES.has(String(
      localSourceUpdate?.progress?.status || localSourceUpdate?.progress?.phase || "",
    ).toLowerCase());
}

const QUICK_ACTIONS = [
  { key: "logout", icon: "DoorOpen", label: "Abmelden", action: "logout" },
  { key: "sync", icon: "RefreshCw", label: "Registry synchronisieren", action: "sync" },
  { key: "my-settings", icon: "Settings", label: "Einstellungen", action: "my-settings" },
  { key: "terminal", icon: "Terminal", label: "Terminal", target: "terminal" },
  { key: "system-monitor", icon: "Activity", label: "Systemmonitor", target: "system-monitor" },
  { key: "live-terminal", icon: "Logs", label: "Live-Terminal", target: "live-terminal" },
  { key: "help", icon: "CircleHelp", label: "Core-Diagnose", target: "diagnostics" },
];

export default function ControlCenterTopBar({
  token,
  backend,
  activeNavigationKey,
  navItems = [],
  searchNotice,
  onSearchNotice,
  onHome,
  onNavigate,
  onLogout,
  onSyncRegistry,
  onMainMenu,
  onOpenMySettings,
}) {
  const [versionOpen, setVersionOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [updateStatus, setUpdateStatus] = useState(null);
  const [updateLoading, setUpdateLoading] = useState(false);
  const [updateAction, setUpdateAction] = useState("");
  const [updateError, setUpdateError] = useState(() => readStoredUpdateError()?.message || "");

  useEffect(() => {
    let cancelled = false;
    let intervalId;
    let automaticCheckHandled = false;
    onSearchNotice?.("");
    let automaticDownloadHandled = false;

    async function loadUpdateStatus({ quiet = true } = {}) {
      if (!token) return;
      if (!quiet) setUpdateLoading(true);
      try {
        let payload = await fetchCoreUpdateStatus(token);
        if (!automaticCheckHandled && payload?.settings?.automaticChecks) {
          automaticCheckHandled = true;
          const result = await checkCoreUpdate(token).catch(() => null);
          if (!cancelled) onSearchNotice?.(checkNotice(result));
          payload = await fetchCoreUpdateStatus(token);
        }
        if (
          !automaticDownloadHandled
          && payload?.settings?.automaticDownload
          && payload?.updateAvailable
          && payload?.updateKind !== "local-source"
          && !["running", "ready"].includes(payload?.workflow?.status)
        ) {
          automaticDownloadHandled = true;
          await prepareCoreUpdate(token).catch(() => null);
          payload = await fetchCoreUpdateStatus(token);
        }
        if (!cancelled) {
          setUpdateStatus(payload);
        }
      } catch (error) {
        if (!cancelled && !quiet) {
          const normalized = normalizeUpdateActionError(
            error,
            "Update-Status konnte nicht geladen werden.",
            "current",
          );
          setUpdateError(normalized.message);
          storeUpdateError(normalized);
        }
      } finally {
        if (!cancelled && !quiet) setUpdateLoading(false);
      }
    }

    loadUpdateStatus({ quiet: false });
    intervalId = window.setInterval(() => loadUpdateStatus({ quiet: true }), 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [token]);

  useEffect(() => {
    if (!versionOpen) return;
    setUpdateError(readStoredUpdateError()?.message || "");
  }, [versionOpen]);

  const backendUptimeLabel = Number.isFinite(backend?.uptimeSeconds)
    ? formatBackendUptime(backend.uptimeSeconds) : "Unbekannt";
  const backendUptimeTitle = backend?.startedAt
    ? `Backend gestartet am ${new Date(backend.startedAt).toLocaleString("de-DE")}` : undefined;
  const versionMismatch = Boolean(
    updateStatus?.currentVersion
    && updateStatus.currentVersion !== BONNI_CORE_VERSION,
  );
  const localSourceUpdateAttention = hasLocalSourceUpdateAttention(updateStatus?.localSourceUpdate);

  const navItemsByKey = useMemo(() => {
    const map = new Map();
    for (const item of navItems) {
      map.set(item.key, item);
      if (item.targetModule) map.set(item.targetModule, item);
    }
    return map;
  }, [navItems]);

  function handleBrandClick() {
    setVersionOpen(false);
    setMenuOpen(false);
    onHome?.();
  }

  function navigateTo(key) {
    const item = navItemsByKey.get(key);
    if (item) {
      onNavigate?.(item);
      return;
    }

    if (["terminal", "system-monitor", "live-terminal"].includes(key)) {
      onNavigate?.({ key });
      return;
    }

    if (key === "changelog") {
      onNavigate?.({ key: "changelog", label: "Änderungsprotokoll" });
      return;
    }

    if (key === "backup") {
      onNavigate?.({ key: "backup", targetModule: "backup", label: "Backup & Wiederherstellung" });
      return;
    }

    if (key === "update-settings") {
      onNavigate?.({ key: "update-settings", label: "Update-Einstellungen" });
      return;
    }

    if (key === "update") {
      onNavigate?.({ key: "update", label: "Aktualisierung" });
      return;
    }

    if (key === "release-notes") {
      onNavigate?.({ key: "changelog", label: "Release Notes" });
    }
  }

  async function handleCheckForUpdates() {
    if (!token || updateAction) return;
    setUpdateAction("check");
    setUpdateError("");
    storeUpdateError(null);
    try {
      const checks = await Promise.allSettled([
        checkCoreUpdate(token),
        checkLocalSourceUpdate(token),
      ]);
      const rejected = checks.find((result) => result.status === "rejected");
      if (rejected?.status === "rejected") throw rejected.reason;
      onSearchNotice?.(checkNotice(checks[0].value, checks[1].value));
      setUpdateStatus(await fetchCoreUpdateStatus(token));
      storeUpdateError(null);
    } catch (error) {
      onSearchNotice?.(checkNotice(null));
      const normalized = normalizeUpdateActionError(error, "Updateprüfung fehlgeschlagen.", "current");
      setUpdateError(normalized.message);
      storeUpdateError(normalized);
    } finally {
      setUpdateAction("");
    }
  }

  function handleUpdateNavigate(key) {
    setVersionOpen(false);
    navigateTo(key);
  }

  function handleQuickAction(action) {
    if (action.action === "sync") {
      onSyncRegistry?.();
      return;
    }

    if (action.action === "logout") {
      onLogout?.();
      return;
    }

    if (action.action === "my-settings") {
      onOpenMySettings?.();
      return;
    }

    if (action.target) {
      navigateTo(action.target);
    }
  }

  return (
    <header className="control-center-topbar cc-unraid-nav">
      <div className="cc-unraid-nav__main">
        <div className="cc-unraid-brand-block">
          <button
            className="cc-unraid-brand"
            type="button"
            onClick={handleBrandClick}
            aria-label="Control Center – zum Dashboard"
            aria-current={!activeNavigationKey ? "page" : undefined}
            title="Zum Dashboard"
          >
            Control Center
          </button>

          <button
            className="cc-version-trigger"
            type="button"
            onClick={() => setVersionOpen((open) => !open)}
            aria-expanded={versionOpen}
            title="Versionsinformationen"
          >
            <span
              className={`cc-version-dot${
                updateStatus?.updateAvailable || versionMismatch
                  ? " is-update"
                  : localSourceUpdateAttention
                    ? " is-local-update"
                    : ""
              }`}
              aria-hidden="true"
            />
            {formatBonniCoreVersion(updateStatus?.currentVersion || BONNI_CORE_VERSION)}
            <span className="cc-version-caret" aria-hidden="true">⌄</span>
          </button>

          {versionOpen ? (
            <CoreUpdatePopover
              status={updateStatus}
              installedVersion={BONNI_CORE_VERSION}
              loading={updateLoading}
              action={updateAction}
              searchNotice={searchNotice}
              error={updateError}
              onCheck={handleCheckForUpdates}
              onNavigate={handleUpdateNavigate}
            />
          ) : null}
        </div>

        <div className="cc-nav-status cc-nav-status--compact" aria-label="Control Center Status">
          <div className="cc-nav-status__meta">
            <span title={backendUptimeTitle}>Backend-Betriebszeit <b>{backendUptimeLabel}</b></span>
          </div>

          <div className="cc-nav-tools" aria-label="Schnellzugriffe">
            {onMainMenu && (
              <button type="button" className="cc-tool-button" onClick={onMainMenu}
                aria-label="Bonni-Hauptmenü" title="Bonni-Hauptmenü">
                <ControlIcon name="AppGrid" />
              </button>
            )}
            <span className="cc-chat-slot" />
            {QUICK_ACTIONS.map((action) => (
              <button
                key={action.key}
                type="button"
                className="cc-tool-button"
                onClick={() => handleQuickAction(action)}
                title={action.title || action.label}
                aria-label={action.label}
                aria-current={action.key === "help" && activeNavigationKey === "diagnostics" ? "page" : undefined}
              >
                <ControlIcon name={action.icon} />
              </button>
            ))}
          </div>
        </div>
      </div>

      <button type="button" className="cc-menu-toggle" aria-expanded={menuOpen}
        aria-controls="cc-navigation" onClick={() => setMenuOpen(open => !open)}>
        <ControlIcon name="Menu"/> Bereiche <ControlIcon name="ChevronDown"/>
      </button>
      <nav id="cc-navigation" className={`cc-primary-nav${menuOpen ? " is-open" : ""}`} aria-label="Control Center Navigation">
        {navItems.filter(item => item.showInTopBar !== false).map((item) => {
          const active = activeNavigationKey === item.key;

          return (
            <button
              key={item.key}
              type="button"
              className={`cc-primary-nav__item${active ? " is-active" : ""}`}
              onClick={() => { setMenuOpen(false); onNavigate?.(item); }}
              title={item.description}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
