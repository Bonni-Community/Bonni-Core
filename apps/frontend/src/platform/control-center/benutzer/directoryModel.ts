export type Kind = "all" | "people" | "technical";
export interface Row {
  key: string;
  login: string;
  searchIndex: string;
  name: string;
  technical: boolean;
  status: string;
  active: boolean;
  usage: string[];
  roles: string[];
  surfaces: string[];
  lastLogin: string;
  activeSessions: number | null;
  hasIdentity: boolean;
  open: (tab?: "uebersicht" | "zugang" | "sessions" | "funktionen" | "identity" | "protokoll") => void;
}

export function isTechnical(technicalOnly: boolean | undefined, usage: string[]) {
  // A mixed identity can still have a personal login. Treat explicit flags as authoritative.
  return technicalOnly ?? (usage.length > 0 && usage.every(label => label === "Technischer Account"));
}

export function directoryPage<T extends Pick<Row, "login" | "technical">>(
  rows: T[], kind: Kind, page: number, size: number, sort: "asc" | "desc" | null,
) {
  const technical = rows.filter(row => row.technical).length;
  const counts = { all: rows.length, people: rows.length - technical, technical };
  const subset = rows.filter(row => kind === "all" || row.technical === (kind === "technical"));
  if (sort) {
    const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });
    subset.sort((a,b) => collator.compare(a.login, b.login) * (sort === "asc" ? 1 : -1));
  }
  const last = Math.max(0, Math.ceil(subset.length / size) - 1);
  const current = Math.min(Math.max(0, page), last);
  const start = current * size;
  return { counts, current, last, start, total: subset.length, items: subset.slice(start, start + size) };
}

export function searchText(value: string) {
  return value.trim().normalize("NFC").toLowerCase()
    .replaceAll("ä", "ae").replaceAll("ö", "oe").replaceAll("ü", "ue").replaceAll("ß", "ss");
}

export function groupRoles(labels: string[]) {
  const groups = new Map<string, Set<string>>();
  for (const raw of labels) {
    const label = raw.trim();
    if (!label) continue;
    const parts = label.match(/^(?:App:\s*)?(.+?)\s*·\s*(.+)$/u);
    const module = parts?.[1].trim() || (label === "Administrator" ? "Control Center" : "Weitere Rollen");
    const role = parts?.[2].trim() || label;
    const permissions = groups.get(module) ?? new Set<string>();
    permissions.add(role);
    groups.set(module, permissions);
  }
  return Array.from(groups, ([name, roles]) => ({ name, roles: Array.from(roles) }));
}

export function detailGroups<T extends Pick<Row, "key" | "technical">>(rows: T[], kind: Kind, selected: string | null) {
  const people = kind === "technical" ? [] : rows.filter(row => !row.technical);
  const technical = kind === "people" ? [] : rows.filter(row => row.technical);
  const visible = [...people, ...technical];
  return { people, technical, selected: visible.find(row => row.key === selected) ?? visible[0] };
}

export type EditorTab = "Rollen" | "Konto" | "Aktivität";
export interface EditorOptions {
  tab: EditorTab;
  setTab: (tab: EditorTab) => void;
  close: () => void;
  saved: () => void;
  onStateChange: (dirty: boolean, busy: boolean) => void;
}

export type DirectoryFilters = { search: string; status: string; area: string; role: string };
export type RoleGroup = ReturnType<typeof groupRoles>[number];

export function filterDirectory<T extends Pick<Row, "searchIndex" | "status" | "roles">>(
  rows: T[], {search, status, area, role}: DirectoryFilters,
) {
  const words = searchText(search).split(/\s+/u).filter(Boolean);
  return rows.filter(row => {
    if (status && row.status !== status) return false;
    if (!words.every(word => row.searchIndex.includes(word))) return false;
    if (!area && !role) return true;
    return groupRoles(row.roles).some(group =>
      (!area || group.name === area) && (!role || group.roles.includes(role)));
  });
}

export function filterChoices(rows: Pick<Row,"roles">[], area: string) {
  const groups = groupRoles(rows.flatMap(row => row.roles));
  const names = groups.map(group => group.name);
  const roles = groups.filter(group => !area || group.name === area).flatMap(group => group.roles);
  const byName = (a:string, b:string) => a.localeCompare(b,"de");
  return {areas:names.sort(byName), roles:[...new Set(roles)].sort(byName)};
}

export function compareRoles(first: string[], second: string[]) {
  const left = groupRoles(first), right = groupRoles(second);
  return groupRoles([...first,...second]).map(({name}) => {
    const a = left.find(group=>group.name===name)?.roles ?? [];
    const b = right.find(group=>group.name===name)?.roles ?? [];
    return {name, a, b, onlyA:a.filter(role=>!b.includes(role)), onlyB:b.filter(role=>!a.includes(role))};
  });
}
