import "./UserDirectory.css";
import "./UserDetails.css";
import UserDirectory from "./UserDirectory";
import SystemStatusFooter from "../layout/SystemStatusFooter";
import { isTechnical, searchText } from "./directoryModel";
import IdentityRegistry from "../../security/identities/IdentityRegistry.jsx";
import ErasureCycleSettings from "../../security/identity/components/ErasureCycleSettings.jsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  createControlCenterLocalMember,
  fetchControlCenterUsers,
} from "../../../system/api/controlCenterUsersApi.js";
import { fetchControlCenterModules } from "../../../system/api/moduleControlApi.js";
import { isForbiddenLoginName } from "../../../system/auth/systemAccountPolicy.js";
import {
  countUnicodeCodePoints,
  validateExactSecret,
} from "../../security/two-factor/model/exactSecretPolicy.js";
import MemberActionWindow from "./window/member/MemberActionWindow.jsx";
import NewMemberWindow from "./window/new-member/NewMemberWindow.jsx";
import {
  buildNewMemberModuleAccess,
  buildNewMemberModuleCatalog,
  cleanNewMemberLoginName,
  createEmptyNewMemberDraft,
  getSelectedModulePermissions,
  getSelectedNewMemberModules,
  isTechnicalOnlySurface,
  isValidEmail,
} from "./window/new-member/newMemberWindowUtils.js";

const EMPTY_DATA = {
  ok: false,
  stats: {
    members: 0,
    activeMembers: 0,
    accounts: 0,
    activeAccounts: 0,
    activeSessions: 0,
    terminalSessions: 0,
    roles: 0,
    invitations: 0,
    technicalAccounts: 0,
    localAccounts: 0,
    oidcAccounts: 0,
    oidcActive: false,
    oidcLastUpdatedAt: null,
  },
  filters: {
    roles: [],
    statuses: ["Aktiviert", "Deaktiviert"],
  },
  members: [],
  users: [],
};

function countAccountsByUsage(data, usageName) {
  const normalizedUsageName = String(usageName || "").toLowerCase();
  return getRows(data).reduce((sum, member) => (
    sum + getAccountList(member).filter((account) => {
      const usageLabels = [
        account.usageLabel,
        ...asArray(account.usageLabels),
      ].filter(Boolean).map((label) => String(label).toLowerCase());

      return usageLabels.some((label) => label.includes(normalizedUsageName));
    }).length
  ), 0);
}

function formatShortDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("de-DE", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function buildStats(data) {
  const stats = data?.stats || EMPTY_DATA.stats;
  const localAccounts = stats.localAccounts ?? countAccountsByUsage(data, "lokal");
  const oidcAccounts = stats.oidcAccounts ?? countAccountsByUsage(data, "oidc");
  const oidcActive = oidcAccounts > 0 || Boolean(stats.oidcActive);
  const oidcUpdatedAt = stats.oidcLastUpdatedAt || stats.oidcLastSyncAt || data?.checkedAt;

  return { local: localAccounts, oidc: oidcAccounts, updated: oidcActive ? formatShortDateTime(oidcUpdatedAt) : "Inaktiv" };
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function getRows(data) {
  if (Array.isArray(data?.members)) return data.members;
  if (Array.isArray(data?.users)) return data.users;
  return [];
}

function getAccountList(member) {
  return asArray(member.accounts);
}

function getPrimaryAccount(member) {
  const accounts = getAccountList(member);
  return accounts.find((account) => account.isActive) || accounts[0] || null;
}

function normalizeUserAccountStatus(member) {
  const account = getPrimaryAccount(member);
  const legacyStatus = String(member?.status || "").trim().toLowerCase();
  const isActive = account
    ? Boolean(account.isActive)
    : ["aktiv", "active", "aktiviert", "enabled"].includes(legacyStatus);

  return {
    ...member,
    status: isActive ? "Aktiviert" : "Deaktiviert",
    statusTone: isActive ? "active" : "inactive",
  };
}

function getMemberIdentity(member) {
  return member?.id || member?.memberId || member?.personId || member?.email || getLoginName(member);
}

function getLoginName(member) {
  const primary = getPrimaryAccount(member);
  return primary?.loginName || member.loginName || member.name || member.displayName || "—";
}


const CONTROL_CENTER_SURFACE = "Control Center";
const APP_SURFACE = "App";
const ADD_ON_SURFACE = "Add-on";
const PLUG_IN_SURFACE = "Plug-in";
const LOCAL_USAGE = "Lokal";
const TECHNICAL_USAGE = "Technischer Account";

function normalizeSurfaceName(label) {
  const value = String(label || "").trim();
  const normalized = value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  if (!normalized) return null;

  if (
    normalized.includes("control") ||
    normalized.includes("adminbereich") ||
    normalized === "admin" ||
    normalized.includes("administrator")
  ) {
    return CONTROL_CENTER_SURFACE;
  }

  if (
    normalized.includes("add-on") ||
    normalized.includes("addon")
  ) {
    return ADD_ON_SURFACE;
  }

  if (
    normalized.includes("plug-in") ||
    normalized.includes("plugin")
  ) {
    return PLUG_IN_SURFACE;
  }

  if (
    normalized === "app" ||
    normalized.startsWith("app:") ||
    normalized.startsWith("access:app:")
  ) {
    return APP_SURFACE;
  }

  return null;
}

function getSurfaceLabels(member) {
  const rawLabels = [
    ...asArray(member.terminalLabels),
    ...asArray(member.surfaceLabels),
    ...asArray(member.accessLabels),
    ...asArray(member.roles),
    member.role,
    ...getAccountList(member).flatMap((account) => [
      ...asArray(account.terminalLabels),
      ...asArray(account.surfaceLabels),
      ...asArray(account.accessLabels),
      ...asArray(account.roles),
      ...asArray(account.capabilities),
      account.type,
      account.providerType,
      account.providerKey,
      account.usageLabel,
    ]),
  ].filter(Boolean);

  const normalizedLabels = rawLabels.map(normalizeSurfaceName).filter(Boolean);

  return [...new Set(normalizedLabels)];
}

function getRoleFromSurfacePrefix(label) {
  const text = String(label || "").trim();
  if (!text.includes(":")) return null;

  const matchingSurface = [
    CONTROL_CENTER_SURFACE,
    APP_SURFACE,
    ADD_ON_SURFACE,
    PLUG_IN_SURFACE,
  ].find((surface) => text.startsWith(`${surface}:`));

  if (!matchingSurface) return null;

  return {
    surface: matchingSurface,
    role: text.slice(matchingSurface.length + 1).trim(),
  };
}

function isSurfaceOnlyLabel(label) {
  const text = String(label || "").trim();
  return Boolean(text && normalizeSurfaceName(text) === text);
}

function addRoleOption(roleMap, surface, role) {
  const normalizedSurface = normalizeSurfaceName(surface) || surface;
  const roles = Array.isArray(role) ? role : [role];

  if (!roleMap[normalizedSurface]) return;

  roles
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .forEach((cleanRole) => roleMap[normalizedSurface].add(cleanRole));
}

function addRoleLabel(roleMap, label, targetSurfaces = []) {
  const text = String(label || "").trim();
  if (!text) return;

  const prefixedRole = getRoleFromSurfacePrefix(text);
  if (prefixedRole) {
    addRoleOption(roleMap, prefixedRole.surface, prefixedRole.role);
    return;
  }

  if (isSurfaceOnlyLabel(text)) return;

  const surfaces = targetSurfaces.length
    ? targetSurfaces
    : [CONTROL_CENTER_SURFACE, APP_SURFACE, ADD_ON_SURFACE, PLUG_IN_SURFACE];

  surfaces.forEach((surface) => addRoleOption(roleMap, surface, text));
}

function buildAvailableSurfaceRoles(rows, globalRoles) {
  const roleMap = {
    [CONTROL_CENTER_SURFACE]: new Set(),
    [APP_SURFACE]: new Set(),
    [ADD_ON_SURFACE]: new Set(),
    [PLUG_IN_SURFACE]: new Set(),
  };

  asArray(globalRoles).forEach((role) => addRoleLabel(roleMap, role));

  rows.forEach((member) => {
    const memberSurfaces = getSurfaceLabels(member);
    const rawSurfaceRoles = member.surfaceRoles || member.rolesBySurface || {};

    if (rawSurfaceRoles && typeof rawSurfaceRoles === "object" && !Array.isArray(rawSurfaceRoles)) {
      Object.entries(rawSurfaceRoles).forEach(([surface, role]) => addRoleOption(roleMap, surface, role));
    }

    [
      ...asArray(member.accessLabels),
      ...asArray(member.roles),
      member.role,
      ...getAccountList(member).flatMap((account) => [
        ...asArray(account.roles),
        ...asArray(account.accessLabels),
        ...asArray(account.capabilities),
      ]),
    ].forEach((role) => addRoleLabel(roleMap, role, memberSurfaces));
  });

  return Object.fromEntries(
    Object.entries(roleMap).map(([surface, roles]) => [
      surface,
      [...roles].sort((left, right) => left.localeCompare(right, "de")),
    ]),
  );
}

function normalizeUsageName(label) {
  const value = String(label || "").trim();
  const normalized = value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  if (!normalized) return null;
  if (normalized.includes("lokal") || normalized.includes("local")) return LOCAL_USAGE;
  if (normalized.includes("techn") || normalized.includes("technical")) return TECHNICAL_USAGE;

  return value;
}

function getUsageLabels(member) {
  const hasMemberUsageLabels = Array.isArray(member.usageLabels);
  const memberUsageLabels = asArray(member.usageLabels).map(normalizeUsageName).filter(Boolean);
  const accountUsageLabels = getAccountList(member)
    .flatMap((account) => [account.usageLabel, ...asArray(account.usageLabels)])
    .map(normalizeUsageName)
    .filter(Boolean);
  const labels = hasMemberUsageLabels ? memberUsageLabels : accountUsageLabels;

  if (member.technicalOnly && !labels.includes(TECHNICAL_USAGE)) {
    labels.unshift(TECHNICAL_USAGE);
  }

  return [...new Set(labels)];
}

function formatDate(value) {
  if (!value) return "—";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function normaliseData(payload) {
  if (!payload || typeof payload !== "object") return EMPTY_DATA;

  const rows = (Array.isArray(payload.members)
    ? payload.members
    : Array.isArray(payload.users)
      ? payload.users
      : []).map(normalizeUserAccountStatus);

  return {
    ...EMPTY_DATA,
    ...payload,
    stats: {
      ...EMPTY_DATA.stats,
      ...(payload.stats || {}),
    },
    filters: {
      ...EMPTY_DATA.filters,
      ...(payload.filters || {}),
      statuses: ["Aktiviert", "Deaktiviert"],
    },
    members: rows,
    users: rows,
  };
}

function getCreateMemberErrorMessage(error) {
  const code = error?.code || error?.data?.code;

  if (code === "LOCAL_MEMBER_ALREADY_EXISTS") {
    return "Dieser Loginname existiert bereits.";
  }

  if (code === "LOCAL_MEMBER_PASSWORD_TOO_SHORT") {
    return "Das Passwort muss mindestens 6 Zeichen haben.";
  }

  if (code === "LOCAL_MEMBER_EMAIL_INVALID") {
    return "Bitte eine gültige E-Mail-Adresse eingeben.";
  }

  if (code === "LOCAL_MEMBER_LOGIN_REQUIRED") {
    return "Bitte einen Loginnamen eingeben.";
  }

  if (code === "LOCAL_MEMBER_DISPLAY_NAME_REQUIRED") {
    return "Bitte einen Anzeigenamen eingeben.";
  }

  if (code === "LOCAL_MEMBER_LOGIN_INVALID") {
    return "Der Loginname darf nur Kleinbuchstaben, Zahlen, Punkt, Minus und Unterstrich enthalten.";
  }

  if (code === "LOCAL_MEMBER_LOGIN_FORBIDDEN") {
    return "Der Benutzername root ist für Systemzwecke gesperrt.";
  }

  if (code === "LOCAL_MEMBER_ACCESS_REQUIRED") {
    return "Bitte mindestens ein Modul und eine Berechtigung auswählen.";
  }

  if (code === "USER_MANAGEMENT_FORBIDDEN") {
    return "Für die Benutzerverwaltung fehlt die Berechtigung.";
  }

  return error?.message || "Mitglied konnte nicht erstellt werden.";
}

const ROLE_LABELS = {
  admin: "Administrator",
  administrator: "Administrator",
};

const ROLE_ORDER = ["Administrator"];

function formatRoleLabel(label) {
  const value = String(label || "").trim();
  const normalized = value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

  return ROLE_LABELS[normalized] || value;
}

function orderRoleLabels(labels) {
  return [...new Set(asArray(labels).map(formatRoleLabel).filter(Boolean))].sort((left, right) => {
    const leftIndex = ROLE_ORDER.indexOf(left);
    const rightIndex = ROLE_ORDER.indexOf(right);

    if (leftIndex !== -1 || rightIndex !== -1) {
      return (leftIndex === -1 ? 999 : leftIndex) - (rightIndex === -1 ? 999 : rightIndex);
    }

    return left.localeCompare(right, "de");
  });
}

function buildCreateMemberPayloadFromDraft(draft, moduleCatalog) {
  const loginName = cleanNewMemberLoginName(draft.loginName);
  const displayName = String(draft.displayName || "").trim() || loginName;
  const moduleAccess = buildNewMemberModuleAccess(draft, moduleCatalog);
  const roles = [...new Set(moduleAccess.flatMap((assignment) => assignment.permissions))];

  return {
    loginName,
    displayName,
    email: String(draft.email || "").trim().toLowerCase() || null,
    password: draft.password,
    usage: draft.usage,
    surface: draft.surface,
    moduleAccess,
    roles,
    isEmergencyUser: false,
  };
}

function validateNewMemberDraft(draft, moduleCatalog) {
  const loginName = cleanNewMemberLoginName(draft.loginName);

  if (!loginName) return "Bitte einen Loginnamen eingeben.";
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(loginName)) return "Der Loginname enthält ungültige Zeichen.";
  if (isForbiddenLoginName(loginName)) return "Der Benutzername root ist für Systemzwecke gesperrt.";
  if (!isValidEmail(String(draft.email || "").trim())) return "Bitte eine gültige E-Mail-Adresse eingeben.";
  const passwordError = validateExactSecret(draft.password, { label: "Das Passwort" });
  if (passwordError) return passwordError;
  if (countUnicodeCodePoints(draft.password) < 6) return "Das Passwort muss mindestens 6 Zeichen haben.";
  if (draft.password !== draft.passwordRepeat) return "Die Passwort-Wiederholung stimmt nicht überein.";
  if (!draft.usage) return "Bitte eine Verwendung auswählen.";
  if (!draft.surface) return "Bitte eine Oberfläche auswählen.";
  if (isTechnicalOnlySurface(draft.surface) && draft.usage !== TECHNICAL_USAGE) {
    return "Add-on- und Plug-in-Zugänge müssen technische Accounts sein.";
  }

  const selectedModules = getSelectedNewMemberModules(draft, moduleCatalog);
  if (!selectedModules.length) {
    return `Bitte mindestens ${draft.surface === APP_SURFACE ? "eine App" : "ein Modul"} auswählen.`;
  }

  const moduleWithoutPermission = selectedModules.find((module) => (
    !getSelectedModulePermissions(draft, module.key).length
  ));
  if (moduleWithoutPermission) {
    return `Bitte unter Funktionen eine Berechtigung für „${moduleWithoutPermission.label}“ auswählen.`;
  }

  return "";
}


function getNewMemberValidationTab(message) {
  if (!message) return "uebersicht";
  if (message.includes("Passwort") || message.includes("E-Mail")) return "zugang";
  if (message.includes("Funktionen") || message.includes("Berechtigung")) return "funktionen";
  return "uebersicht";
}

export default function UserPage({ token, overview = null, onNavigate, erasureReviewerAccountId = null }) {
  const [identitiesOpen, setIdentitiesOpen] = useState(false);
  const [data, setData] = useState(EMPTY_DATA);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [directoryVersion, setDirectoryVersion] = useState(0);
  const [selectedMember, setSelectedMember] = useState(null);
  const [actionTab, setActionTab] = useState("uebersicht");
  const [creatingMember, setCreatingMember] = useState(false);
  const [newMemberOpen, setNewMemberOpen] = useState(false);
  const [newMemberTab, setNewMemberTab] = useState("uebersicht");
  const [newMemberDraft, setNewMemberDraft] = useState(() => createEmptyNewMemberDraft());
  const [newMemberError, setNewMemberError] = useState("");
  const [moduleCatalog, setModuleCatalog] = useState(() => buildNewMemberModuleCatalog([]));
  const [moduleCatalogLoading, setModuleCatalogLoading] = useState(false);
  const [moduleCatalogError, setModuleCatalogError] = useState("");

  const userRequest = useRef(null);
  const loadUsers = useCallback(async () => {
    userRequest.current?.abort();
    const controller = new AbortController();
    userRequest.current = controller;
    setLoading(true);
    setError("");

    try {
      const payload = await fetchControlCenterUsers(token, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const nextData = normaliseData(payload);
      setData(nextData);

      if (!nextData.ok) {
        setError(nextData.message || "Mitglieder- und Accountdaten konnten nicht geladen werden.");
      }
    } catch (loadError) {
      if (controller.signal.aborted) return;
      console.error("Control Center Mitglieder konnten nicht geladen werden", loadError);
      setData(EMPTY_DATA);
      setError(loadError?.message || "Mitglieder- und Accountdaten konnten nicht geladen werden.");
    } finally {
      if (!controller.signal.aborted) {
        userRequest.current = null;
        setLoading(false);
      }
    }
  }, [token]);

  const loadModuleCatalog = useCallback(async () => {
    setModuleCatalogLoading(true);
    setModuleCatalogError("");

    try {
      const modulePackages = await fetchControlCenterModules(token);
      setModuleCatalog(buildNewMemberModuleCatalog(modulePackages));
    } catch (loadError) {
      console.error("Modulkatalog für Benutzerzugänge konnte nicht geladen werden", loadError);
      setModuleCatalog(buildNewMemberModuleCatalog([]));
      setModuleCatalogError("Die Manifeste der installierten Apps konnten nicht geladen werden.");
    } finally {
      setModuleCatalogLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadUsers();
    const refresh = window.setInterval(() => { if (!userRequest.current) loadUsers(); }, 30_000);

    return () => { window.clearInterval(refresh); userRequest.current?.abort(); };
  }, [loadUsers]);

  useEffect(() => {
    loadModuleCatalog();
  }, [loadModuleCatalog]);

  const rows = useMemo(() => getRows(data), [data]);
  const stats = useMemo(() => buildStats(data), [data]);
  const availableRoles = useMemo(() => {
    const rolesFromApi = Array.isArray(data.filters?.roles) ? data.filters.roles : [];
    const rolesFromRows = rows.flatMap((member) =>
      asArray(member.roles).length ? member.roles : asArray(member.accessLabels)
    );

    return [...new Set([...rolesFromApi, ...rolesFromRows].filter(Boolean))]
      .sort((left, right) => left.localeCompare(right, "de"));
  }, [data, rows]);

  const availableSurfaceRoles = useMemo(
    () => buildAvailableSurfaceRoles(rows, availableRoles),
    [availableRoles, rows],
  );

  const handleAddMember = useCallback(() => {
    setNewMemberDraft(createEmptyNewMemberDraft());
    setNewMemberTab("uebersicht");
    setNewMemberError("");
    setError("");
    setNewMemberOpen(true);
    loadModuleCatalog();
  }, [loadModuleCatalog]);

  const handleCloseNewMember = useCallback(() => {
    if (creatingMember) return;

    setNewMemberOpen(false);
    setNewMemberError("");
  }, [creatingMember]);

  const handleCreateMember = useCallback(async () => {
    if (creatingMember) return;

    const validationMessage = validateNewMemberDraft(newMemberDraft, moduleCatalog);
    if (validationMessage) {
      setNewMemberError(validationMessage);
      setNewMemberTab(getNewMemberValidationTab(validationMessage));
      return;
    }

    const payload = buildCreateMemberPayloadFromDraft(newMemberDraft, moduleCatalog);

    setCreatingMember(true);
    setNewMemberError("");
    setError("");

    try {
      await createControlCenterLocalMember(token, payload);
      await loadUsers();
      setDirectoryVersion(value => value + 1);
      setSearch(payload.loginName);
      setNewMemberOpen(false);
      setNewMemberDraft(createEmptyNewMemberDraft());
    } catch (createError) {
      console.error("Mitglied konnte nicht erstellt werden", createError);
      const message = getCreateMemberErrorMessage(createError);
      setNewMemberError(message);
      setNewMemberTab(getNewMemberValidationTab(message));
    } finally {
      setCreatingMember(false);
    }
  }, [creatingMember, loadUsers, moduleCatalog, newMemberDraft, token]);

  const openMemberAction = useCallback((member, nextTab = "uebersicht") => {
    setSelectedMember(member);
    setActionTab(nextTab);
  }, []);

  const closeMemberAction = useCallback(() => {
    setSelectedMember(null);
  }, []);

  const handleMemberChange = useCallback((nextMember) => {
    const selectedKey = getMemberIdentity(selectedMember);

    setData((currentData) => {
      const nextRows = getRows(currentData).map((row) => (
        getMemberIdentity(row) === selectedKey ? normalizeUserAccountStatus(nextMember) : row
      ));

      return {
        ...currentData,
        members: nextRows,
        users: nextRows,
      };
    });

    setSelectedMember(nextMember);
  }, [selectedMember]);


  const handleMemberDelete = useCallback((deletedMember) => {
    const deletedKey = getMemberIdentity(deletedMember || selectedMember);

    setData((currentData) => {
      const nextRows = getRows(currentData).filter((row) => getMemberIdentity(row) !== deletedKey);

      return {
        ...currentData,
        members: nextRows,
        users: nextRows,
      };
    });

    setSelectedMember(null);
    loadUsers();
  }, [loadUsers, selectedMember]);

  const entries = useMemo(() => rows.map((member, index) => {
    const login = getLoginName(member);
    const usage = getUsageLabels(member);
    const technical = isTechnical(member.technicalOnly, usage);
    const name = [member.name, member.displayName, member.email].find(value => value && value !== login && value !== "—");
    return {
      key: String(getMemberIdentity(member) || index), login, name: name || "",
      searchIndex: searchText([login, member.loginName, member.name, member.displayName, member.email, member.memberNumber,
        ...getAccountList(member).flatMap(account => [account.loginName, account.email])].filter(Boolean).join(" ")),
      technical, usage, status: member.status, active: member.statusTone === "active",
      roles: orderRoleLabels(asArray(member.accessLabels).length ? member.accessLabels : member.roles),
      surfaces: getSurfaceLabels(member), lastLogin: formatDate(member.lastLoginAt),
      activeSessions: Number.isInteger(member.activeSessions) ? member.activeSessions : null,
      hasIdentity: Boolean(member.personId),
      open: (tab) => openMemberAction(member, tab),
    };
  }), [rows, openMemberAction]);

  return (
    <>
    <section className="cc-user-page">
      <UserDirectory key={directoryVersion} entries={entries} ready={data.ok} loading={loading} error={error}
        search={search} setSearch={setSearch} creating={creatingMember} refresh={loadUsers}
        dialogOpen={Boolean(selectedMember || newMemberOpen || identitiesOpen)}
        renderEditor={(row, options) => {
          const member = rows.find((item, index) => String(getMemberIdentity(item) || index) === row.key);
          if (!member) return null;
          return <MemberActionWindow key={row.key} member={member} token={token}
            inline={{ ...options, row }} moduleCatalog={moduleCatalog}
            moduleCatalogLoading={moduleCatalogLoading} moduleCatalogError={moduleCatalogError}
            availableSurfaceRoles={availableSurfaceRoles} onTabChange={() => options.setTab("Rollen")}
            onClose={options.close} onMemberChange={() => {options.saved();loadUsers();}}/>;
        }}
        identities={() => setIdentitiesOpen(true)} add={handleAddMember} access={stats}
        erasure={erasureReviewerAccountId ? <ErasureCycleSettings token={token} actorAccountId={erasureReviewerAccountId}/> : null}
      />

      {identitiesOpen ? <IdentityRegistry token={token} onClose={() => setIdentitiesOpen(false)} /> : null}

      {newMemberOpen ? (
        <NewMemberWindow
          draft={newMemberDraft}
          activeTab={newMemberTab}
          creating={creatingMember}
          error={newMemberError}
          moduleCatalog={moduleCatalog}
          moduleCatalogError={moduleCatalogError}
          moduleCatalogLoading={moduleCatalogLoading}
          onTabChange={setNewMemberTab}
          onDraftChange={setNewMemberDraft}
          onCreate={handleCreateMember}
          onClose={handleCloseNewMember}
        />
      ) : null}

      {selectedMember ? (
        <MemberActionWindow
          member={selectedMember}
          erasureReviewerAccountId={erasureReviewerAccountId}
          activeTab={actionTab}
          availableSurfaceRoles={availableSurfaceRoles}
          moduleCatalog={moduleCatalog}
          moduleCatalogError={moduleCatalogError}
          moduleCatalogLoading={moduleCatalogLoading}
          token={token}
          onTabChange={setActionTab}
          onClose={closeMemberAction}
          onMemberChange={handleMemberChange}
          onMemberDelete={handleMemberDelete}
        />
      ) : null}
    </section>
    <div className="cc-overview cc-user-status">
      <SystemStatusFooter overview={overview} onNavigate={onNavigate}/>
    </div>
    </>
  );
}
