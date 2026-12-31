import { useEffect, useMemo, useRef, useState } from "react";
import BrandLogo from "../brand/BrandLogo.jsx";
import UserPanel from "../auth/UserPanel.jsx";
import { fetchFeatureModules } from "../feature-modules/featureModuleApi.js";
import { createDashboardDocumentIntegration } from "../api/dashboardDocumentsApi.js";
import MemberDesktopPage from "./pages/MemberDesktopPage.jsx";
import { desktopApplications, desktopOwnerKey } from "./desktopHostModel.js";
import "./BonniDesktopPage.css";

/** The shared personal desktop is mounted by Core and is independent of installed apps. */
export default function BonniDesktopPage({
  token, user, shell, branding, initialOpen, appLogoUrl, appLabel,
  onBack, onOpenIndex, onOpenTarget, onOpenDashboard,
  onOpenMySettings, onOpenMyDocuments, onOpenProgramCatalog, onOpenProgram, programWindowsHost, onLogout,
}) {
  const ownerKey = desktopOwnerKey(user, shell, window.location.origin);
  const [sidebarSnapshot, setSidebarSnapshot] = useState({ ownerKey: null, mode: "full" });
  const sidebarMode = sidebarSnapshot.ownerKey === ownerKey ? sidebarSnapshot.mode : "full";
  useEffect(() => {
    let mode = "full";
    try {
      const saved = ownerKey && window.localStorage.getItem(`bonni.desktop.sidebar.v1:${ownerKey}`);
      if (["full", "compact", "hidden"].includes(saved)) mode = saved;
    } catch { /* The controls remain usable when browser storage is unavailable. */ }
    setSidebarSnapshot({ ownerKey, mode });
  }, [ownerKey]);
  function changeSidebar(mode) {
    setSidebarSnapshot({ ownerKey, mode });
    try { if (ownerKey) window.localStorage.setItem(`bonni.desktop.sidebar.v1:${ownerKey}`, mode); } catch { /* Session-only layout. */ }
  }
  const [registry, setRegistry] = useState({ token: null, ownerKey: null, modules: [] });
  const callbacksRef = useRef({ onOpenTarget });
  callbacksRef.current = { onOpenTarget };
  const registeredApplications = useMemo(() => desktopApplications(user, shell,
    registry.token === token && registry.ownerKey === ownerKey ? registry.modules : [],
    (id) => callbacksRef.current.onOpenTarget?.(id)), [user, shell, registry, token, ownerKey]);
  const stueberlInstalled = registeredApplications.some((entry) => entry.id === "app.stueberlapp");
  const accountId = String(user?.accountId || user?.id || "");
  const documentProvider = useMemo(() => createDashboardDocumentIntegration({ token, ownerKey, accountId, stueberlInstalled }),
    [token, ownerKey, accountId, stueberlInstalled]);
  const [targetSnapshot, setTargetSnapshot] = useState({ provider: null, targets: [] });

  useEffect(() => () => documentProvider.dispose?.(), [documentProvider]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setTargetSnapshot({ provider: documentProvider, targets: [] });
    documentProvider.loadTargets(controller.signal).then((result) => {
      if (active && !controller.signal.aborted) setTargetSnapshot({ provider: documentProvider,
        targets: Array.isArray(result?.targets) ? result.targets : [] });
    }).catch(() => {
      if (active && !controller.signal.aborted) setTargetSnapshot({ provider: documentProvider, targets: [] });
    });
    return () => { active = false; controller.abort(); };
  }, [documentProvider]);

  useEffect(() => {
    if (!token || !ownerKey) return undefined;
    const controller = new AbortController();
    let active = true;
    setRegistry({ token, ownerKey, modules: [] });
    fetchFeatureModules(token, { signal: controller.signal }).then((modules) => {
      if (active && !controller.signal.aborted) setRegistry({ token, ownerKey, modules });
    }).catch(() => {
      // The desktop and personal documents remain available without an app registry.
      if (active && !controller.signal.aborted) setRegistry({ token, ownerKey, modules: [] });
    });
    return () => { active = false; controller.abort(); };
  }, [token, ownerKey, shell]);

  const applications = useMemo(() => desktopApplications(user, shell,
    registry.token === token && registry.ownerKey === ownerKey ? registry.modules : [], (id) => callbacksRef.current.onOpenTarget?.(id),
    targetSnapshot.provider === documentProvider ? targetSnapshot.targets : []),
  [user, shell, registry, token, ownerKey, targetSnapshot, documentProvider]);
  const desktopShell = useMemo(() => ({
    ...shell,
    desktopApplications: applications,
    desktopDocumentProvider: documentProvider,
    onOpenMySettings,
    onOpenDashboard,
    onOpenProgramCatalog,
    onOpenProgram,
    programWindowsHost,
    onOpenProfile: onOpenMySettings,
    onLogout,
  }), [shell, applications, documentProvider, onOpenMySettings, onOpenDashboard, onOpenProgramCatalog, onOpenProgram, programWindowsHost, onLogout]);

  return <main className={`bonni-personal-desktop bonni-personal-desktop--${sidebarMode}`} aria-label="Bonni Dashboard">
    {sidebarMode === "hidden" && <button className="bonni-personal-desktop__restore" type="button"
      onClick={() => changeSidebar("full")} title="Sidebar einblenden" aria-label="Sidebar einblenden">☰</button>}
    <aside className="bonni-personal-desktop__sidebar" aria-label="Dashboard Navigation">
      <div className="bonni-personal-desktop__brand">
        {appLogoUrl ? <img src={appLogoUrl} alt={appLabel || "Anwendung"} />
          : <BrandLogo branding={branding} />}
      </div>
      <nav className="bonni-personal-desktop__navigation" aria-label="Bonni Bereiche">
        <button type="button" className="is-current" onClick={onOpenDashboard} aria-current="page">
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4M3 13h18" /></svg>
          <span>Dashboard</span>
        </button>
        {appLabel && onBack && <button type="button" onClick={onBack}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 5-7 7 7 7M7 12h14" /></svg><span>{appLabel}</span>
        </button>}
      </nav>
      <div className="bonni-personal-desktop__user">
        <UserPanel user={user} shell={shell} onOpenIndex={onOpenIndex} desktopMenu
          onOpenDashboard={onOpenDashboard} onOpenMySettings={onOpenMySettings}
          onOpenMyDocuments={onOpenMyDocuments} onLogout={onLogout} />
      </div>
      <div className="bonni-personal-desktop__sidebar-controls" role="group" aria-label="Sidebar anpassen">
        <button type="button" title="Sidebar ausblenden" aria-label="Sidebar ausblenden" onClick={() => changeSidebar("hidden")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM10 4v16m7-12-4 4 4 4" /></svg>
        </button>
        <button type="button" title="Sidebar verkleinern" aria-label="Sidebar verkleinern" aria-pressed={sidebarMode === "compact"} onClick={() => changeSidebar("compact")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM9 4v16M6 9v6" /></svg>
        </button>
        <button type="button" title="Sidebar vollständig anzeigen" aria-label="Sidebar vollständig anzeigen" aria-pressed={sidebarMode === "full"} onClick={() => changeSidebar("full")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h16v16H4zM11 4v16M6 8h2m-2 4h2m-2 4h2" /></svg>
        </button>
      </div>
    </aside>
    <div className="bonni-personal-desktop__workspace">
      <MemberDesktopPage token={token} user={user} shell={desktopShell}
        ownerKey={ownerKey} initialOpen={initialOpen} />
    </div>
  </main>;
}
