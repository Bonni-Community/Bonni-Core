import {useEffect, useRef, useState} from "react";
import {apiRequest} from "../../../system/api/apiClient.js";
import {scanner} from "../../../system/feature-modules/worksLicense";

type Props={accountId:string;token:string;disabled:boolean};
type Registration={revision:string|null;personId:string};
const normalize=(value:string)=>/^[a-zA-Z0-9 ]+$/.test(value)?value.replaceAll(" ","").toUpperCase():"";
export default function LicenseBinding({accountId,token,disabled}:Props){
  const url="/api/system/user/"+encodeURIComponent(accountId)+"/driving-license";
  const [record,setRecord]=useState<Registration|null>(null);
  const [note,setNote]=useState("");
  const [pending,setPending]=useState(false);
  const [edit,setEdit]=useState(false);
  const [checked,setChecked]=useState(false);
  const first=useRef<HTMLInputElement>(null),second=useRef<HTMLInputElement>(null);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>{
    const controller=new AbortController();active.current=controller;
    setRecord(null);setEdit(false);setChecked(false);setNote("");setPending(false);
    apiRequest(url,{token,signal:controller.signal,sensitive:true,allowFailover:false,cache:"no-store"})
      .then(result=>{if(!controller.signal.aborted&&result?.personId)setRecord(result);})
      .catch(()=>{/* Non-admin, own account or no personal profile. */});
    return ()=>controller.abort();
  },[url,token]);
  if(!record)return null;
  const {revision,personId}=record;
  async function save(remove:boolean){
    const signal=active.current?.signal;
    if(!signal||signal.aborted||pending||disabled)return;
    if(remove&&!window.confirm("Die Zuordnung für diesen Führerschein entfernen?"))return;
    if(!remove&&!checked)return;
    setPending(true);setNote("");
    try{
      let digest="";
      if(!remove){
        const number=normalize(first.current?.value||"");
        if(number.length!==11||!/[0-9]/.test(number.slice(-6))){setNote("Bitte alle elf Zeichen ohne die Feldbezeichnung eingeben.");return;}
        if(number!==normalize(second.current?.value||"")){setNote("Die Eingaben weichen voneinander ab.");return;}
        digest=await (await scanner()).field5Digest(number);
      }
      if(signal.aborted)return;
      const body=remove?{action:"remove",revision,personId}:{action:"register",revision,personId,digest,originalChecked:true};
      const next=await apiRequest(url,{token,signal,method:"POST",body,sensitive:true,allowFailover:false,cache:"no-store"});
      if(signal.aborted)return;
      if(next?.personId!==personId||(remove?next.revision!==null:!next.revision))throw Error();
      setRecord(next);setEdit(false);setChecked(false);setNote(remove?"Zuordnung entfernt.":"Führerschein zugeordnet.");
    }catch(error){
      if(!signal.aborted)setNote(error&&typeof error==="object"&&"status" in error&&error.status===409
        ?"Nummer bereits vergeben oder Eintrag geändert. Bitte Konto erneut öffnen.":"Speichern nicht möglich. Bitte erneut versuchen.");
    }finally{if(!signal.aborted)setPending(false);}
  }
  return <section className="ud-license">
    <h3>Führerschein · Works</h3>
    <p>{revision?"Feld 5 ist zugeordnet.":"Noch keine Nummer hinterlegt."}</p>
    {edit&&<>
      <label>Feld 5 · elf Zeichen<input ref={first} type="password" maxLength={24} autoComplete="new-password" spellCheck={false} disabled={pending||disabled}/></label>
      <label>Nummer wiederholen<input ref={second} type="password" maxLength={24} autoComplete="new-password" spellCheck={false} disabled={pending||disabled}/></label>
      <label><input type="checkbox" checked={checked} disabled={pending||disabled} onChange={event=>setChecked(event.target.checked)}/>Ich habe Original und Person geprüft.</label>
      <p>Bonni speichert nur einen Vergleichswert.</p>
    </>}
    <div className="ud-shortcuts">
      {edit?<><button type="button" disabled={!checked||pending||disabled} onClick={()=>void save(false)}>Zuordnung speichern</button>
        <button type="button" disabled={pending} onClick={()=>{setEdit(false);setNote("");setChecked(false);}}>Abbrechen</button></>:
      <><button type="button" disabled={pending||disabled} onClick={()=>{setNote("");setEdit(true);}}>{revision?"Nummer ändern":"Nummer hinterlegen"}</button>
        {revision&&<button type="button" disabled={pending||disabled} onClick={()=>void save(true)}>Entfernen</button>}</>}
    </div>
    <p role="status">{pending?"Speichert …":note}</p>
  </section>;
}
