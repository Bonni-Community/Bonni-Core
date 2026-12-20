import { useMemo, useState, useEffect, useRef, useCallback, type ReactNode } from "react";
import ControlIcon from "../layout/ControlIcon";
import { AccountIcon, AreaIcon, Icon, State } from "./DirectoryIcons";
import { compareRoles, directoryPage, filterChoices, filterDirectory, groupRoles,
  type Kind, type Row, type EditorTab, type EditorOptions } from "./directoryModel";

export interface DirectoryProps {
  entries: Row[];
  loading: boolean;
  creating: boolean;
  error: string;
  ready: boolean;
  search: string;
  setSearch: (value: string) => void;
  add: () => void;
  identities: () => void;
  refresh: () => void;
  access: { local: number; oidc: number; updated: string };
  erasure?: ReactNode;
  dialogOpen: boolean;
  renderEditor: (row: Row, options: EditorOptions) => ReactNode;
}

function Comparison({rows, pair, back}: {rows: Row[]; pair: [Row,Row]; back: () => void}) {
  const [diff,setDiff] = useState(false);
  const [keys,setKeys] = useState(pair.map(row=>row.key));
  const selected = keys.map(key=>rows.find(row=>row.key===key));
  const [left,right] = selected;
  if (!left || !right) return <div className="ud-error">Ein Konto ist nicht mehr verfügbar. <button onClick={back}>Zurück</button></div>;
  const groups = compareRoles(left.roles,right.roles);
  const count = groups.reduce((n,g)=>n+g.onlyA.length+g.onlyB.length,0);
  return <section className="ud-card ud-compare">
    <header><button onClick={back}><Icon name="back"/>Zurück</button><h2>Rollen vergleichen</h2>
      <b>{count} {count===1?"Unterschied":"Unterschiede"}</b>
      <label><input type="checkbox" checked={diff} onChange={()=>setDiff(!diff)}/>Nur Unterschiede</label>
    </header>
    <div className="ud-overflow"><table><thead><tr><th>Bereich</th>
      {[left,right].map((row,i)=><th key={i}><div><AccountIcon row={row}/>
        <select aria-label={i?"Zweites Konto":"Erstes Konto"} value={row.key} onChange={event=>{
          const next=[...keys]; next[i]=event.target.value; setKeys(next);
        }}>{rows.filter(r=>r.key!==keys[1-i]).map(r=><option key={r.key} value={r.key}>{r.login}</option>)}</select>
        <State row={row}/></div></th>)}
    </tr></thead><tbody>
      {groups.filter(g=>!diff||g.onlyA.length+g.onlyB.length>0).map(g=><tr key={g.name}>
        <th scope="row"><div><AreaIcon name={g.name}/>{g.name}</div></th>
        {[[g.a,g.onlyA],[g.b,g.onlyB]].map(([all,unique],i)=><td key={i}>
          {(diff?unique:all).map(role=><span key={role} className={unique.includes(role)?"unique":""}>{role}</span>)}
          {!(diff?unique:all).length && (all.length?"Keine zusätzliche Rolle":"Keine Rolle")}
        </td>)}
      </tr>)}
      {(!groups.length||diff&&!count)&&<tr><td colSpan={3}>Beide Konten haben dieselben Rollen.</td></tr>}
    </tbody></table></div>
    <div className="ud-foot">Orange markierte Rollen sind nur einem der beiden Konten zugewiesen.</div>
  </section>;
}

function PersonRow({row, checked, toggle, selected, open}: {
  row: Row; checked:boolean; toggle:()=>void; selected:boolean; open:(tab:EditorTab)=>void;
}) {
  const groups = groupRoles(row.roles);
  const roles = groups.flatMap(g=>g.roles);
  const first = roles.find(r=>r==="Administrator") ?? roles.find(r=>r==="Manager") ?? roles[0];
  const areas = groups.length ? groups.map(g=>g.name) : row.surfaces;
  return <tr className={selected?"ud-current":checked?"ud-checked":""}
    onClick={()=>open("Rollen")}>
    <td className="ud-choice" onClick={e=>e.stopPropagation()}><input type="checkbox" aria-label={row.login+" auswählen"} checked={checked} onChange={toggle}/></td>
    <td><button type="button" className="ud-profile" aria-expanded={selected}>
      <AccountIcon row={row}/><span className="ud-label"><strong>{row.login}</strong>
      <span>{row.name || (row.technical?"Technisches Konto":"Person")}</span></span></button></td>
    <td className="ud-status"><State row={row}/></td>
    <td className="ud-type">{row.technical?"Technisch":"Person"}</td>
    <td className="ud-areas"><div title={areas.join(", ")}>
      {areas.slice(0,3).map(area=><AreaIcon key={area} name={area}/>)}
      {areas.length===1?<span>{areas[0]}</span>:areas.length>3?"+"+(areas.length-3):!areas.length?"—":null}
    </div></td>
    <td className="ud-roles"><button type="button" title={row.roles.join("\n")}>{first || "Keine"}
      {roles.length>1&&<b>+{roles.length-1}</b>}</button></td>
    <td className="ud-last">{row.lastLogin}</td>
    <td className="ud-actions"><div>
      {([["edit","Bearbeiten","Konto"],["key","Rollen","Rollen"],["clock","Aktivität","Aktivität"]] as const).map(([icon,title,tab])=>
        <button type="button" key={tab} title={title} aria-label={row.login+" · "+title}
          onClick={e=>{e.stopPropagation();open(tab)}}><Icon name={icon}/></button>)}</div></td>
  </tr>;
}

const kinds: [Kind,string][] = [["all","Alle Konten"],["people","Personen"],["technical","Technische Konten"]];
export default function UserDirectory(props: DirectoryProps) {
  const {entries,loading,error,ready,search,access} = props;
  const [kind,setKind] = useState<Kind>("all");
  const [showFilters,setShowFilters] = useState(false);
  const [status,setStatus] = useState("");
  const [area,setArea] = useState("");
  const [role,setRole] = useState("");
  const [sort,setSort] = useState<"asc"|"desc"|null>(null);
  const [page,setPage] = useState(0);
  const [size,setSize] = useState(10);
  const [selected,setSelected] = useState("");
  const [tab,setTab] = useState<EditorTab>("Rollen");
  const [checked,setChecked] = useState<string[]>([]);
  const [compare,setCompare] = useState(false);
  const [success,setSuccess] = useState("");
  const [dirty,setDirty] = useState(false);
  const [busy,setBusy] = useState(false);
  const onStateChange = useCallback((changed:boolean,saving:boolean)=>{setDirty(changed);setBusy(saving)},[]);
  const input = useRef<HTMLInputElement>(null);
  const choices = useMemo(()=>filterChoices(entries,area),[entries,area]);
  const filtered = useMemo(()=>filterDirectory(entries,{status,area,role,search}),[entries,status,area,role,search]);
  const {current,last,start,total,items} = useMemo(()=>directoryPage(filtered,kind,page,size,sort),[filtered,kind,page,size,sort]);
  const counts = useMemo(()=>directoryPage(entries,"all",0,1,null).counts,[entries]);
  const row = items.find(r=>r.key===selected);
  const chosen = useMemo(()=>{
    const keys = new Set(checked);
    return entries.filter(entry=>keys.has(entry.key));
  },[entries,checked]);
  const pair: [Row,Row] | null = useMemo(()=>chosen.length===2 ? [chosen[0],chosen[1]] : null,[chosen]);
  const active = [area,role,status].filter(Boolean).length;
  const enabled = filtered.filter(r=>r.active&&(kind==="all"||r.technical===(kind==="technical"))).length;
  const leave = () => !busy && (!dirty || window.confirm("Ungespeicherte Änderungen verwerfen?"));
  const close = () => {setSelected("");onStateChange(false,false)};
  const open = (key:string,nextTab:EditorTab) => {
    if (key!==selected) {
      if(!leave()) return;
      onStateChange(false,false);setSelected(key);
    }
    setTab(nextTab);
  };
  const filterChange = (apply:()=>void) => {
    if(!leave()) return;
    close();setChecked([]);setPage(0);apply();
  };
  const reset = () => { setRole("");setArea("");setStatus("") };
  const resetAll = () => filterChange(()=>{reset();props.setSearch("");setKind("all");setShowFilters(false)});
  const changeSort = () => filterChange(()=>setSort(sort==="asc"?"desc":sort==="desc"?null:"asc"));
  const setSearch = (s:string) => filterChange(()=>props.setSearch(s));
  const clearSearch = () => {setSearch("");input.current?.focus()};
  useEffect(()=>{
    if(selected && !row) {setSelected("");onStateChange(false,false)}
    if(compare&&!pair) setCompare(false);
  },[selected,row,compare,pair,onStateChange]);
  useEffect(()=>{
    if(!success)return;
    const timeout=window.setTimeout(()=>setSuccess(""),3400);
    return ()=>window.clearTimeout(timeout);
  },[success]);
  useEffect(()=>{
    function key(e:KeyboardEvent) {
      if(props.dialogOpen || e.defaultPrevented || document.querySelector('[role="dialog"],dialog[open]')) return;
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"&&!compare) {
        e.preventDefault();input.current?.focus();input.current?.select();
      }
      if(e.key==="Escape") {
        if(compare)setCompare(false);
        else if(document.activeElement===input.current && search){e.preventDefault();clearSearch()}
        else if(row&&leave()) close();
      }
    }
    window.addEventListener("keydown",key);
    return ()=>window.removeEventListener("keydown",key);
  });
  const allPage = items.length>0&&items.every(r=>checked.includes(r.key));
  const choosePage = () => setChecked(allPage ? checked.filter(key=>!items.some(r=>r.key===key)) :
    [...new Set([...checked,...items.map(r=>r.key)])]);
  const moveFocus = (event: React.KeyboardEvent<HTMLTableSectionElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".ud-profile"));
    const index = buttons.findIndex(button=>button===event.target);
    if(index<0) return;
    const steps: Record<string,number> = {ArrowUp:index-1, ArrowDown:index+1, Home:0, End:buttons.length-1};
    if(!(event.key in steps))return;
    event.preventDefault();
    const next = Math.min(buttons.length-1,Math.max(0,steps[event.key]));
    buttons[next]?.focus();
    if(row && !dirty && !busy) open(items[next].key,tab);
  };
  const goTo = (n:number) => {if(leave()){close();setPage(n)}};
  return <div className="ud-directory">
    <div className="ud-heading">
      <h1>Benutzer</h1>
      <div className="ud-buttons">
        <button type="button" className="ud-button" onClick={props.identities}><Icon name="qr"/>Identitäten &amp; QR</button>
        <button type="button" className="ud-button ud-primary" onClick={()=>{if(leave()){close();props.add()}}} disabled={props.creating||loading}>
          <Icon name="plus" size={18}/>{props.creating?"Wird erstellt …":"Mitglied hinzufügen"}</button>
      </div>
    </div>
    {success&&<div className="ud-success" role="status"><Icon name="checkmark"/>{success}</div>}
    {compare&&pair?<Comparison rows={entries} pair={pair} back={()=>setCompare(false)}/>:
    <div className={"ud-layout"+(row?" ud-open":"")}>
    <section className="ud-card ud-list" aria-label="Mitgliederverwaltung">
      <div className="ud-toolbar">
        <div className="ud-tabs" role="group" aria-label="Kontotyp">
          {kinds.map(([key,label])=><button key={key} type="button" aria-pressed={kind===key}
            onClick={()=>filterChange(()=>setKind(key))}>{label}<span>{ready?counts[key]:"–"}</span></button>)}
        </div>
        <div className="ud-tools">
          <div className="ud-search" role="search" onClick={()=>input.current?.focus()}>
            <Icon name="search" size={18}/>
            <input ref={input} type="search" aria-label="Benutzer suchen" value={search} placeholder="Benutzer suchen"
              title="Name oder Benutzername" autoComplete="off" aria-keyshortcuts="Control+k Meta+k"
              onChange={e=>setSearch(e.target.value)}
              onKeyDown={e=>{if(e.key==="ArrowDown") {e.preventDefault();document.querySelector<HTMLButtonElement>(".ud-profile")?.focus()}}}/>
            {search?<><span>{total} Treffer</span><button aria-label="Suche löschen" onClick={clearSearch}><Icon name="x" size={15}/></button></>:
              <kbd>{/Mac|iPad|iPhone/.test(navigator.platform)?"⌘ K":"Strg K"}</kbd>}
          </div>
          <button type="button" className="ud-button" aria-expanded={showFilters} aria-label="Filter"
            onClick={()=>setShowFilters(!showFilters)}><Icon name="filter"/>Filter{active>0&&<span>{active}</span>}</button>
        </div>
      </div>
      {showFilters && <div className="ud-filters">
        <select aria-label="Status" value={status} onChange={e=>filterChange(()=>setStatus(e.target.value))}>
          <option value="">Alle Status</option><option>Aktiviert</option><option>Deaktiviert</option>
        </select>
        <select aria-label="Bereich" value={area} onChange={e=>filterChange(()=>{setArea(e.target.value);setRole("")})}>
          <option value="">Alle Bereiche</option>{choices.areas.map(a=><option key={a}>{a}</option>)}
        </select>
        <select aria-label="Rolle" value={role} onChange={e=>filterChange(()=>setRole(e.target.value))}>
          <option value="">Alle Rollen</option>{choices.roles.map(r=><option key={r}>{r}</option>)}
        </select>
        <button type="button" onClick={()=>filterChange(reset)}><Icon name="reset" size={15}/>Filter zurücksetzen</button>
      </div>}
      {chosen.length>0&&<div className="ud-bulk">
        <b>{chosen.length} ausgewählt</b><button onClick={()=>setChecked([])}>Auswahl aufheben</button>
        {pair?<button className="ud-button" onClick={()=>{if(leave()){close();setCompare(true)}}}><Icon name="compare"/>Rollen vergleichen</button>:
          <span>Für den Vergleich zwei Konten auswählen</span>}
      </div>}
      {error && <div className="ud-error" role="alert">{error}</div>}
      <div className="ud-overflow">
      <table className="ud-table" aria-label="Benutzerkonten" aria-busy={loading}>
        <thead><tr>
          <th className="ud-choice"><input type="checkbox" aria-label="Diese Seite auswählen" checked={allPage} disabled={!items.length} onChange={choosePage}/></th>
          <th scope="col" aria-sort={sort==="asc"?"ascending":sort==="desc"?"descending":"none"}>
            <button type="button" onClick={changeSort}>Benutzer{sort?(sort==="asc"?" ↑":" ↓"):<Icon name="sort" size={14}/>}</button>
          </th>
          <th scope="col">Status</th><th scope="col" className="ud-type">Kontotyp</th><th scope="col">Bereiche</th>
          <th scope="col">Rollen</th><th scope="col" className="ud-last">Letzte Anmeldung</th><th scope="col" className="ud-actions">Aktionen</th>
        </tr></thead>
        <tbody onKeyDown={moveFocus}>{items.map(r=><PersonRow key={r.key} row={r} selected={r.key===selected} checked={checked.includes(r.key)}
          toggle={()=>setChecked(prev=>prev.includes(r.key)?prev.filter(key=>key!==r.key):[...prev,r.key])} open={t=>open(r.key,t)}/>)}
          {!items.length&&!error&&<tr><td className="ud-empty" colSpan={8}>
            {loading?"Benutzer werden geladen …":"Kein passendes Konto gefunden"}
            {!loading&&(search||active>0||kind!=="all")&&<button onClick={resetAll}>Suche und Filter zurücksetzen</button>}
          </td></tr>}
        </tbody>
      </table>
      </div>
      <div className="ud-foot">
        <span role="status">{ready ? (last?(start+1)+"–"+(start+items.length)+" von "+total:total+" von "+entries.length)+" Konten" : "–"}</span>
        {ready&&<span className="ud-live">{enabled} aktiviert · {total-enabled} deaktiviert</span>}
        {(total>10||size!==10)&&<div className="ud-pagination">
          <select aria-label="Benutzer pro Seite" value={size} onChange={e=>filterChange(()=>setSize(Number(e.target.value)))}>
            {[10,25,50].map(n=><option key={n} value={n}>{n} pro Seite</option>)}
          </select>
          <button className="ud-icon" disabled={current===0} onClick={()=>goTo(current-1)} aria-label="Vorherige Seite">‹</button>
          <button className="ud-icon" disabled={current===last} onClick={()=>goTo(current+1)} aria-label="Nächste Seite">›</button>
        </div>}
        <button type="button" className="ud-refresh" aria-label="Aktualisieren" title="Aktualisieren · automatisch alle 30 Sekunden" disabled={loading} onClick={props.refresh}><ControlIcon name="RefreshCw" size={14}/></button>
      </div>
    </section>
    {row&&props.renderEditor(row,{tab,setTab,onStateChange,close,saved:()=>{setSuccess("Änderungen gespeichert.");close()}})}
    </div>}
    <div className="ud-extras">
      <details className="ud-access">
        <summary><Icon name="key" size={17}/>Zugänge &amp; Anmeldung<ControlIcon name="ChevronDown" size={15}/></summary>
        <dl>{[["Lokale Zugänge",access.local],["OIDC-Zugänge",access.oidc],["OIDC-Aktualisierung",access.updated]].map(([label,value])=>
          <div key={label}><dt>{label}</dt><dd>{ready ? value : "–"}</dd></div>)}</dl>
      </details>
      {props.erasure}
    </div>
  </div>;
}
