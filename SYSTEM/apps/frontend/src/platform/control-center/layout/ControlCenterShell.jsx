import { controlCenterLabels as labels } from "../language/index.js";
import ControlCenterTopBar from "./ControlCenterTopBar.jsx";

export default function ControlCenterShell({
  token,
  backend,
  user,
  loading,
  activeModule,
  activeNavigationKey,
  navItems,
  message,
  searchNotice,
  onSearchNotice,
  onHome,
  onNavigate,
  onLogout,
  onSyncRegistry,
  onMainMenu,
  onOpenMySettings,
  children,
}) {
  return (
    <div className="control-center-root">
      <ControlCenterTopBar
        token={token}
        backend={backend}
        user={user}
        activeModule={activeModule}
        activeNavigationKey={activeNavigationKey}
        navItems={navItems}
        searchNotice={searchNotice}
        onSearchNotice={onSearchNotice}
        onHome={onHome}
        onNavigate={onNavigate}
        onLogout={onLogout}
        onSyncRegistry={onSyncRegistry}
        onMainMenu={onMainMenu}
        onOpenMySettings={onOpenMySettings}
      />

      <main className="control-center-content">
        <div className="control-center-status">
          {loading ? labels.common.loading : message}
        </div>
        {children}
      </main>
    </div>
  );
}
