import LicenseBinding from "./LicenseBinding";
import {useEffect, useRef} from "react";
import { AccountIcon, AreaIcon, Icon, State } from "./DirectoryIcons";
import {groupRoles, type EditorOptions, type Row} from "./directoryModel";

interface DetailsProps extends EditorOptions {
  licenseToken?:string;
  licenseAccountId?:string;
  row: Row;
  login: string;
  displayName: string;
  enabled: boolean;
  locked: boolean;
  modules: {key:string; name:string; options:string[]; selected:string[]}[];
  busy: boolean;
  dirty: boolean;
  stale: boolean;
  error: string;
  setLogin: (value:string)=>void;
  setDisplayName: (value:string)=>void;
  toggleActive: ()=>void;
  togglePermission: (key:string, role:string)=>void;
  save: ()=>void;
  reset: ()=>void;
}

export default function UserDetails(props: DetailsProps) {
  const {row,tab,setTab,dirty,busy,onStateChange,stale,modules,close}=props;
  const panel=useRef<HTMLElement>(null);
  useEffect(()=>onStateChange(dirty,busy),[dirty,busy,onStateChange]);
  useEffect(()=>{
    if (window.matchMedia("(max-width: 979px)").matches) panel.current?.scrollIntoView({block:"start"});
  },[row.key]);
  const groups = modules.length ? modules : groupRoles(row.roles).map(({name,roles})=>({
    key:name,name,options:roles,selected:roles,
  }));
  const count=groups.reduce((n,g)=>n+g.selected.length,0);
  const dismiss=()=>{if(!busy&&(!dirty||window.confirm("Ungespeicherte Änderungen verwerfen?")))close()};
  const more=(target:Parameters<Row["open"]>[0])=>{
    if(!busy&&(!dirty||window.confirm("Ungespeicherte Änderungen verwerfen?"))) {
      close();row.open(target);
    }
  };
  return <aside ref={panel} className="ud-card ud-panel" aria-label={"Kontodetails für "+row.login}>
    <header>
      <AccountIcon row={row}/>
      <div><h2>{row.login}</h2><p>{row.name || (row.technical?"Technisches Konto":"Person")}</p></div>
      <State row={row}/>
      <button onClick={dismiss} aria-label="Schließen" disabled={busy}><Icon name="x" size={19}/></button>
    </header>
    <div className="ud-tabs" role="group" aria-label="Kontodetails">
      {(["Rollen","Konto","Aktivität"] as const).map(t=>
        <button key={t} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t}{t==="Rollen"&&<span>{count}</span>}</button>)}
    </div>
    {tab==="Rollen"?<div className="ud-permissions">
      {groups.map(g=><section key={g.key}>
        <h3><AreaIcon name={g.name}/>{g.name}</h3>
        <div>{g.options.map(role=><label key={role}>
          <input type="checkbox" aria-label={g.name+" · "+role} checked={g.selected.includes(role)}
            disabled={!modules.length||busy||stale}
            onChange={()=>props.togglePermission(g.key,role)}/>{role}
        </label>)}</div>
      </section>)}
      {!count&&!groups.length&&<p>Keine Rollen zugeordnet.</p>}
      <button className="ud-link" onClick={()=>more("funktionen")}>Rollen verwalten <Icon name="arrow" size={14}/></button>
    </div>:tab==="Konto"?<div className="ud-form">
      <label>Benutzername<input value={props.login} disabled={props.locked||busy||stale} onChange={e=>props.setLogin(e.target.value)}/></label>
      <label>Anzeigename<input value={props.displayName} disabled={busy||stale} onChange={e=>props.setDisplayName(e.target.value)}/></label>
      <label><input type="checkbox" checked={props.enabled} disabled={props.locked||busy||stale} onChange={props.toggleActive}/>Konto aktiviert</label>
      <dl><div><dt>Zugangsart</dt><dd>{row.usage.join(" · ")||"—"}</dd></div>
        <div><dt>Oberflächen</dt><dd>{row.surfaces.join(" · ")||"—"}</dd></div></dl>
      <div className="ud-shortcuts"><button onClick={()=>more("uebersicht")}>Bearbeiten</button>
        <button onClick={()=>more("zugang")}>Zugänge</button>
        {row.hasIdentity&&<button onClick={()=>more("identity")}>Identität &amp; QR</button>}</div>
      {!row.technical&&props.licenseToken&&props.licenseAccountId&&<LicenseBinding key={props.licenseAccountId} token={props.licenseToken} accountId={props.licenseAccountId} disabled={busy||stale||dirty}/>}
    </div>:<div className="ud-form">
      <dl><div><dt>Letzte Anmeldung</dt><dd>{row.lastLogin}</dd></div>
        <div><dt>Aktive Sitzungen</dt><dd>{row.activeSessions??"—"}</dd></div></dl>
      <div className="ud-shortcuts"><button onClick={()=>more("sessions")}>Sitzungen</button>
        <button onClick={()=>more("protokoll")}>Protokoll</button></div>
    </div>}
    {(stale||props.error)&&<p role="alert" className="ud-error">{stale?"Das Konto wurde inzwischen geändert. Bitte den Entwurf verwerfen und die neuen Angaben prüfen.":props.error}</p>}
    <footer>
      <button className="ud-button" disabled={busy} onClick={dirty?props.reset:close}>{dirty?"Verwerfen":"Schließen"}</button>
      <button className="ud-button ud-primary" disabled={busy||stale||!dirty||!props.login.trim()} onClick={props.save}>
        <Icon name="check"/>{busy?"Speichert …":"Speichern"}</button>
    </footer>
  </aside>;
}
