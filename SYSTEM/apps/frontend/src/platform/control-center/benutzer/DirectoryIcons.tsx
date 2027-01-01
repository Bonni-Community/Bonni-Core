import type { Row } from "./directoryModel";
const icons = {
  columns:"M3 4h18v16H3zM9 4v16M15 4v16",
  checkmark:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6",
  core:"M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  food:"m3 3 6 6m-4-8 6 6M2 5l5 5c1.7 1.7 4 1 5-1.6l.2-1.4M9 10l11 11m-17 0 7-7m3-3c3-5 5-8 8-8 1 3-.8 6-4 9l-2 1z",
  calendar:"M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2z M7 3v4m10-4v4M3 10h18m-14 5h.3m4.7 0h.3m4.7 0h.3M7 18h.3m4.7 0h.3",
  ledger:"M5 3h14q1 0 1 1v17l-3-1.7-2.5 1.7-2.5-1.7-2.5 1.7L7 19.3 4 21V4q0-1 1-1zM8 8h8m-8 4h8m-8 4h4",
  search:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  plus:"M12 4v16M4 12h16", edit:"M14 5 19 10M4 20l5-1L21 7a2.9 2.9 0 0 0-4-4L5 15z",
  filter:"M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
  compare:"M3 7h17m-4-4 4 4-4 4m5 6H4m4-4-4 4 4 4",
  arrow:"M9 6l6 6-6 6", down:"m6 9 6 6 6-6", back:"M20 12H4l6-6M4 12l6 6",
  qr:"M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h2v3h-2zM20 14v2M14 21h3m3-2v2 M6.5 6.5h.1m11-.1h.1M6.5 17.5h.1",
  bar:"M4 4h16l-8 10-8-10zm3 4h10m-5 6v6m-4 1h8M16 8l5-6",
  monitor:"M5 4h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V6q0-2 2-2z M9 21h6m-3 0v-4",
  chef:"M6 17v-6a4 4 0 1 1 2-7 5 5 0 0 1 8 0 4 4 0 1 1 2 7v6H6z M6 17v4h12v-4",
  sort:"M8 19V5L5 8M8 5l3 3m5-3v14l-3-3m3 3 3-3",
  key:"M12 16a5 5 0 1 1-10 0 5 5 0 1 1 10 0m-1-3L21 3m-4 4 3 3m-6 0 2 2",
  clock:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2",
  check:"M4 12l5 5 11-11", x:"M6 6l12 12M6 18 18 6",
  reset:"M4 5v6h6M4 11a8 8 0 1 1 2 7",
  user:"M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2",
};
export const Icon=({name,size=17}:{name:keyof typeof icons;size?:number})=><svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} aria-hidden="true"><path d={icons[name]}/></svg>;

export function AccountIcon({row}: {row: Row}) {
  const role = row.roles.join(" ");
  const name = !row.technical ? "user" : /barkeeper/i.test(role) ? "bar" : /küche/i.test(role) ? "chef" : "monitor";
  return <span className={"ud-avatar "+(row.technical?"machine":"blue")}><Icon name={name} size={19}/></span>;
}

export function AreaIcon({name}: {name: string}) {
  const id = name.toLowerCase().replace("ü","ue");
  const key = id==="control center" ? "core" : id==="stueberlapp" ? "food" :
    id==="hocketapp" ? "calendar" : id==="kontorapp" ? "ledger" : "columns";
  return <span role="img" aria-label={name} title={name} className={"ud-mark "+key}><Icon name={key} size={16}/></span>;
}

export function State({row}: {row: Row}) {
  return <span className="ud-state"><span className={row.active ? "ud-active" : "ud-disabled"}>{row.status}</span></span>;
}
