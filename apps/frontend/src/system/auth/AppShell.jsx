import { useEffect, useMemo, useRef, useState } from "react";

import useSession from "./useSession.js";
import LoginView from "./LoginView.jsx";
import BonniCoreIndex from "./BonniCoreIndex.jsx";
import { getNativeApplicationMemberEntry } from "./memberNavigation.js";
import ControlCenter from "../../platform/control-center/ControlCenter.jsx";
import FeatureModuleHost from "../feature-modules/FeatureModuleHost.jsx";
import { fetchFeatureModule, isFeatureModuleActive } from "../feature-modules/featureModuleApi.js";
import { createProgramSessionsHost } from "../feature-modules/programSessionsHost.js";
import {setMediaUploadSession} from "../feature-modules/moduleMediaQueue.ts";
import ShellAddonDock from "../addons/ShellAddonDock.jsx";
import MySettingsPage from "../../platform/my-settings/MySettingsPage.jsx";
import BonniDesktopPage from "../desktop/BonniDesktopPage.jsx";
import { clearLocalFolderConnections, synchronizeLocalFolderSession } from "../desktop/api/localFolderApi.js";
import { desktopOwnerKey } from "../desktop/desktopHostModel.js";
import { useBranding } from "../brand/BrandContext.jsx";
import {
  canOpenControlCenter,
  canOpenLaunchTarget,
  canOpenSystemUpdate,
  getLaunchTarget,
  getWorkspaceForLaunchTarget,
  normalizeLaunchTarget,
} from "./accessPolicy.js";
import {
  DOCUMENT_ARCHIVE_PATH,
  getInitialActiveTarget,
  getInitialRouteIntent,
  resolveInitialRouteIntent,
  isRetiredPortalLocation,
  isPersonalDesktopTarget,
} from "./appShellRouting.js";
import {
  getRuntimeEndpointState,
  resetRuntimeEndpoint,
  subscribeRuntimeEndpoint,
} from "../api/runtimeEndpointRouter.js";
import "./AppShell.css";

function RuntimeEndpointBanner({ status }) {
  if (!status || status.mode !== "emergency") {
    return null;
  }

  return (
    <div
      style={{
        position: "sticky",
        top: 0,
        zIndex: 9999,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        padding: "10px 16px",
        background: "#3a2600",
        color: "#ffe8b2",
        borderBottom: "1px solid rgba(255,255,255,0.18)",
        fontSize: 14,
      }}
    >
      <span>
        <strong>Notlauf aktiv:</strong> Das aktive Backend ist nicht erreichbar oder nicht gesund.
        Die Oberfläche nutzt jetzt das Emergency-Backend.
      </span>
      <button
        type="button"
        onClick={resetRuntimeEndpoint}
        style={{
          border: "1px solid rgba(255,255,255,0.35)",
          borderRadius: 999,
          background: "transparent",
          color: "inherit",
          padding: "6px 10px",
          cursor: "pointer",
        }}
      >
        Active erneut prüfen
      </button>
    </div>
  );
}

function RuntimeShell({ runtimeEndpoint, children }) {
  return (
    <>
      <RuntimeEndpointBanner status={runtimeEndpoint} />
      {children}
    </>
  );
}

function currentAppPresentation(activeTarget, shell) {
  const navigation = [
    ...(Array.isArray(shell?.permissions?.navigation) ? shell.permissions.navigation : []),
    ...(Array.isArray(shell?.navigation) ? shell.navigation : []),
  ];
  const entry = navigation.find((item) => (
    normalizeLaunchTarget(item?.appRoute || item?.route || item?.key) === activeTarget
  ));
  return {
    label: entry?.label || entry?.name || "",
    logoUrl: entry?.logoUrl || entry?.iconUrl || entry?.imageUrl || "",
  };
}

export default function AppShell() {
  const { branding } = useBranding();
  const {
    token,
    user,
    shell,
    shellLoading,
    reloadShell,
    loginName,
    password,
    twoFactorChallenge,
    twoFactorProofValues,
    twoFactorRecoveryMode,
    message,
    activeArea,
    allowedWorkspaces,
    setLoginName,
    setPassword,
    setTwoFactorProofValue,
    setTwoFactorRecoveryMode,
    setActiveArea,
    login,
    submitTwoFactor,
    cancelTwoFactor,
    endRevokedSession: sessionEndRevokedSession,
    suspendRevokedSession: sessionSuspendRevokedSession,
    applyOwnProfile,
    logout: sessionLogout,
  } = useSession();
  function endRevokedSession(...args) { clearLocalFolderConnections(); return sessionEndRevokedSession(...args); }
  function suspendRevokedSession(...args) { clearLocalFolderConnections(); return sessionSuspendRevokedSession(...args); }
  function logout(...args) { clearLocalFolderConnections(); return sessionLogout(...args); }
  const localOwnerKey = desktopOwnerKey(user, shell, window.location.origin);
  useEffect(() => {
    if (token && localOwnerKey) synchronizeLocalFolderSession(localOwnerKey, token);
    else clearLocalFolderConnections();
  }, [token, localOwnerKey]);

  useEffect(() => {
    setMediaUploadSession({token,user});
    return () => setMediaUploadSession({});
  }, [token,user?.accountId,user?.id]);

  const [runtimeEndpoint, setRuntimeEndpoint] = useState(() => getRuntimeEndpointState());
  const authenticated = Boolean(token && user);
  const launchTarget = useMemo(() => getLaunchTarget(user, shell), [user, shell]);
  const launchWorkspace = useMemo(
    () => getWorkspaceForLaunchTarget(launchTarget, user, shell),
    [launchTarget, user, shell],
  );
  const controlCenterAllowed = useMemo(() => canOpenControlCenter(user, shell), [user, shell]);
  const systemUpdateAllowed = useMemo(() => canOpenSystemUpdate(user, shell), [user, shell]);
  const initialRouteIntentRef = useRef(getInitialRouteIntent(window.location.pathname));
  const [initialRouteIntentPending, setInitialRouteIntentPending] = useState(() => (
    Boolean(initialRouteIntentRef.current)
  ));
  const [routeAuthorizationFallbackReady, setRouteAuthorizationFallbackReady] = useState(false);
  const [activeTarget, setActiveTarget] = useState(() => (
    getInitialActiveTarget(window.location.pathname, launchTarget, window.location.hash)
  ));
  const programOwnerKey = JSON.stringify([user?.accountId || user?.id || "", shell?.identity?.organizationId || user?.organizationId || ""]);
  const [programCatalogSnapshot, setProgramCatalogSnapshot] = useState({ token: null, ownerKey: null, enabled: false });
  const [programCatalogView, setProgramCatalogView] = useState("installed");
  const programCatalogInstalled = Boolean(token && user && programCatalogSnapshot.token === token
    && programCatalogSnapshot.ownerKey === programOwnerKey && programCatalogSnapshot.enabled
    && canOpenLaunchTarget("addon.docker", user, shell));
  const programSessionsRef = useRef(null);
  const [programWindowsHost, setProgramWindowsHost] = useState(null);
  const programContextRef = useRef(null);
  programContextRef.current = { token, ownerKey: programOwnerKey, allowed: programCatalogInstalled };
  const [settingsOpen, setSettingsOpen] = useState(() => window.location.pathname === "/my-settings");
  const settingsVisible = authenticated && settingsOpen;
  const documentsReturnTargetRef = useRef(launchTarget || "home");
  const activeWorkspace = useMemo(
    () => getWorkspaceForLaunchTarget(activeTarget, user, shell) || activeArea,
    [activeTarget, activeArea, user, shell],
  );
  const settingsApp = useMemo(
    () => currentAppPresentation(activeTarget, shell),
    [activeTarget, shell],
  );
  const nativeMemberEntry = useMemo(
    () => getNativeApplicationMemberEntry(activeTarget, user, shell, activeWorkspace),
    [activeTarget, activeWorkspace, user, shell],
  );

  useEffect(() => subscribeRuntimeEndpoint(setRuntimeEndpoint), []);

  useEffect(() => {
    let cancelled = false;
    if (!token || !user || !canOpenLaunchTarget("addon.docker", user, shell)) {
      setProgramCatalogSnapshot({ token, ownerKey: programOwnerKey, enabled: false });
      return () => { cancelled = true; };
    }
    setProgramCatalogSnapshot((current) => current.token === token && current.ownerKey === programOwnerKey
      ? current : { token, ownerKey: programOwnerKey, enabled: false });
    fetchFeatureModule(token, "addon.docker").then((value) => {
      if (!cancelled) setProgramCatalogSnapshot({ token, ownerKey: programOwnerKey, enabled: Boolean(value && isFeatureModuleActive(value)) });
    }).catch(() => {
      if (!cancelled) setProgramCatalogSnapshot({ token, ownerKey: programOwnerKey, enabled: false });
    });
    return () => { cancelled = true; };
  }, [token, user, shell, programOwnerKey]);

  // Owned by Core, so minimizing survives navigation away from the add-on frame.
  // Revoking access or changing the signed-in owner closes local views and stops grant renewal.
  useEffect(() => {
    if (!programCatalogInstalled) return undefined;
    const host = createProgramSessionsHost({ moduleId: "addon.docker", getToken: () => {
      const current = programContextRef.current;
      return current?.allowed && current.ownerKey === programOwnerKey ? current.token : null;
    } });
    programSessionsRef.current = host;
    setProgramWindowsHost(host);
    return () => {
      host.dispose();
      if (programSessionsRef.current === host) programSessionsRef.current = null;
      setProgramWindowsHost((current) => current === host ? null : current);
    };
  }, [programCatalogInstalled, token, programOwnerKey]);

  useEffect(() => {
    if (initialRouteIntentRef.current) return;
    setActiveTarget((current) => (
      isPersonalDesktopTarget(current) ? current : launchTarget
    ));
    if (launchWorkspace) setActiveArea(launchWorkspace);
  }, [launchTarget, launchWorkspace, user?.accountId, user?.id]);

  useEffect(() => {
    const leaveRetiredPage = () => {
      if (!isRetiredPortalLocation(window.location.pathname, window.location.hash)) return;
      setActiveTarget("home");
      window.history.replaceState(null, "", "/");
    };
    leaveRetiredPage();
    window.addEventListener("popstate", leaveRetiredPage);
    window.addEventListener("hashchange", leaveRetiredPage);
    return () => {
      window.removeEventListener("popstate", leaveRetiredPage);
      window.removeEventListener("hashchange", leaveRetiredPage);
    };
  }, []);

  useEffect(() => {
    const intent = initialRouteIntentRef.current;
    if (!intent || !initialRouteIntentPending) return undefined;

    if (!authenticated) {
      if (routeAuthorizationFallbackReady) setRouteAuthorizationFallbackReady(false);
      return undefined;
    }

    if (!shell && !shellLoading && !routeAuthorizationFallbackReady) {
      const timer = window.setTimeout(() => setRouteAuthorizationFallbackReady(true), 0);
      return () => window.clearTimeout(timer);
    }

    const decision = resolveInitialRouteIntent({
      intent,
      authenticated,
      authorizationReady: !shellLoading && (Boolean(shell) || routeAuthorizationFallbackReady),
      systemUpdateAllowed,
    });
    if (decision.state === "pending") return undefined;

    initialRouteIntentRef.current = null;
    setInitialRouteIntentPending(false);
    setActiveTarget(decision.activeTarget);
    window.history.replaceState(null, "", decision.pathname);
    return undefined;
  }, [
    authenticated,
    initialRouteIntentPending,
    routeAuthorizationFallbackReady,
    shell,
    shellLoading,
    systemUpdateAllowed,
  ]);

  function openControlCenter() {
    if (!controlCenterAllowed) {
      openMainMenu();
      return;
    }

    setActiveTarget("control-center");
    window.history.replaceState(null, "", "/control-center");
  }

  function openMainMenu() {
    setActiveTarget("home");
    window.history.replaceState(null, "", "/");
  }

  function openTarget(target) {
    const normalized = normalizeLaunchTarget(target);
    if (!normalized || !canOpenLaunchTarget(normalized, user, shell)) {
      openMainMenu();
      return;
    }

    const workspace = getWorkspaceForLaunchTarget(normalized, user, shell);
    if (workspace) setActiveArea(workspace);
    setActiveTarget(normalized);
    window.history.replaceState(null, "", `/#${normalized}`);
  }

  function openProgramCatalog(view) {
    const current = programContextRef.current;
    if (!programCatalogInstalled || !current?.allowed || current.token !== token || current.ownerKey !== programOwnerKey
      || !["installed", "catalog"].includes(view)) return;
    setProgramCatalogView(view);
    openTarget("addon.docker");
  }

  function openProgramSession(url, presentation) {
    const current = programContextRef.current;
    if (!programCatalogInstalled || !current?.allowed || current.token !== token || current.ownerKey !== programOwnerKey) return Promise.resolve(false);
    return programSessionsRef.current?.open(url, presentation) || Promise.resolve(false);
  }

  function openDashboard() {
    setActiveTarget((current) => {
      if (!isPersonalDesktopTarget(current)) documentsReturnTargetRef.current = current || "home";
      return "dashboard";
    });
    window.history.replaceState(null, "", "/dashboard");
  }

  function openMySettings() {
    setSettingsOpen(true);
    window.history.replaceState(null, "", "/my-settings");
  }

  function closeMySettings() {
    setSettingsOpen(false);
    if (activeTarget === "control-center" && controlCenterAllowed) {
      window.history.replaceState(null, "", "/control-center");
    } else if ((activeTarget?.startsWith("app.") || activeTarget === "addon.docker") && canOpenLaunchTarget(activeTarget, user, shell)) {
      window.history.replaceState(null, "", `/#${activeTarget}`);
    } else if (activeTarget === "document-archive") {
      window.history.replaceState(null, "", DOCUMENT_ARCHIVE_PATH);
    } else if (activeTarget === "my-documents") {
      window.history.replaceState(null, "", "/my-documents");
    } else if (activeTarget === "dashboard") {
      window.history.replaceState(null, "", "/dashboard");
    } else {
      window.history.replaceState(null, "", "/");
    }
  }

  function finishSettingsRevokedSession(reason) {
    setSettingsOpen(false);
    endRevokedSession(reason);
  }

  function openMyDocuments(section) {
    const archive = section === "document-archive";
    setActiveTarget((current) => {
      if (!isPersonalDesktopTarget(current)) documentsReturnTargetRef.current = current || "home";
      return archive ? "document-archive" : "my-documents";
    });
    window.history.replaceState(null, "", archive ? DOCUMENT_ARCHIVE_PATH : "/my-documents");
  }

  function closeMyDocuments() {
    const target = documentsReturnTargetRef.current || "home";
    if (target === "control-center" && controlCenterAllowed) {
      openControlCenter();
      return;
    }
    if ((target.startsWith("app.") || target === "addon.docker") && canOpenLaunchTarget(target, user, shell)) {
      openTarget(target);
      return;
    }
    openMainMenu();
  }

  let content;

  if (!token || !user) {
    content = (
      <LoginView
        loginName={loginName}
        password={password}
        twoFactorChallenge={twoFactorChallenge}
        twoFactorProofValues={twoFactorProofValues}
        twoFactorRecoveryMode={twoFactorRecoveryMode}
        message={message}
        onLoginNameChange={setLoginName}
        onPasswordChange={setPassword}
        onTwoFactorProofChange={setTwoFactorProofValue}
        onTwoFactorRecoveryModeChange={setTwoFactorRecoveryMode}
        onCancelTwoFactor={cancelTwoFactor}
        onSubmit={twoFactorChallenge ? submitTwoFactor : login}
      />
    );
  } else if (shellLoading && !shell) {
    content = <div style={{ padding: 24 }}>Lade Bonni Core...</div>;
  } else if (initialRouteIntentPending) {
    content = <div style={{ padding: 24 }}>Update-Berechtigung wird geprüft...</div>;
  } else if (isPersonalDesktopTarget(activeTarget)) {
    const sourceApp = currentAppPresentation(documentsReturnTargetRef.current, shell);
    content = <BonniDesktopPage
      token={token}
      user={user}
      shell={shell}
      branding={branding}
      initialOpen={activeTarget === "document-archive" ? "document-archive" : activeTarget === "my-documents" ? "documents" : undefined}
      appLogoUrl={sourceApp.logoUrl}
      appLabel={sourceApp.label}
      onBack={closeMyDocuments}
      onOpenIndex={openMainMenu}
      onOpenTarget={openTarget}
      onOpenProgramCatalog={programCatalogInstalled ? openProgramCatalog : undefined}
      onOpenProgram={programCatalogInstalled ? openProgramSession : undefined}
      programWindowsHost={programWindowsHost}
      onOpenDashboard={openDashboard}
      onOpenMySettings={openMySettings}
      onOpenMyDocuments={openMyDocuments}
      onLogout={logout}
    />;
  } else if (activeTarget === "control-center" && controlCenterAllowed) {
    content = (
      <ControlCenter
        token={token}
        user={user}
        shell={shell}
        activeWorkspace={activeWorkspace}
        allowedWorkspaces={allowedWorkspaces}
        onChangeWorkspace={setActiveArea}
        onLogout={logout}
        onMainMenu={openMainMenu}
        onOpenMySettings={openMySettings}
      />
    );
  } else if (
    (activeTarget?.startsWith("app.") || activeTarget === "addon.docker")
    && canOpenLaunchTarget(activeTarget, user, shell)
  ) {
    content = (
      <FeatureModuleHost
        moduleId={activeTarget}
        memberSection={activeTarget === "addon.docker" ? programCatalogView : nativeMemberEntry?.section}
        token={token}
        user={user}
        shell={shell}
        branding={branding}
        activeWorkspace={activeWorkspace}
        allowedWorkspaces={allowedWorkspaces}
        onChangeWorkspace={setActiveArea}
        onLogout={logout}
        fallbackRoute={activeTarget}
        onBack={openMainMenu}
        onOpenControlCenter={controlCenterAllowed ? openControlCenter : undefined}
        onOpenMySettings={openMySettings}
        onOpenDashboard={openDashboard}
        onOpenMyDocuments={openMyDocuments}
        onOpenProgramCatalog={programCatalogInstalled ? openProgramCatalog : undefined}
        onOpenProgramSession={programCatalogInstalled ? openProgramSession : undefined}
      />
    );
  } else {
    content = (
      <BonniCoreIndex
        user={user}
        shell={shell}
        onOpenTarget={openTarget}
        onOpenControlCenter={openControlCenter}
        onOpenMySettings={openMySettings}
        onOpenMyDocuments={openMyDocuments}
        onOpenDashboard={openDashboard}
        onLogout={logout}
      />
    );
  }

  return (
    <RuntimeShell runtimeEndpoint={runtimeEndpoint}>
      <div
        className={`bonni-app-shell__surface${settingsVisible ? " is-settings-open" : ""}`}
        aria-hidden={settingsVisible || undefined}
        inert={settingsVisible ? "" : undefined}
      >
        {content}
        {token && user ? (
          <ShellAddonDock
            activeModuleId={activeTarget}
            token={token}
            user={user}
            shell={shell}
            branding={branding}
            activeWorkspace={activeWorkspace}
            allowedWorkspaces={allowedWorkspaces}
            onLogout={logout}
            onChangeWorkspace={setActiveArea}
            onOpenMySettings={openMySettings}
          />
        ) : null}
      </div>
      {settingsVisible ? (
        <MySettingsPage
          token={token}
          user={user}
          shell={shell}
          onClose={closeMySettings}
          onSessionRevoked={finishSettingsRevokedSession}
          onSessionInvalidated={suspendRevokedSession}
          onProfileUpdated={applyOwnProfile}
          appLogoUrl={settingsApp.logoUrl}
          appLogoAlt={settingsApp.label}
        />
      ) : null}
    </RuntimeShell>
  );
}
