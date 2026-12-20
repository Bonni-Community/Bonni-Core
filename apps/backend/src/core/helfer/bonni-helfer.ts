/** Bonni Helfer. Only bounded observations may cross this interface.
 * No document text, identifiers, pictures, account numbers or learned examples. */
export const HELFER_VERSION = 'bonni.helfer/v1' as const;
const kinds = ['unknown','mixed','receipt','ticket','food','equipment','recipe','driving_license','cable_table'] as const;
const goals = ['auto','barcode','receipt','driving_license','cable_table'] as const;
type Kind = typeof kinds[number];
type Goal = typeof goals[number];
type Action = 'review'|'choose'|'retry'|'guided_scan';
type Item = Readonly<{confidence:number; ambiguousLetter:boolean}>;
type Signals = Readonly<{
  goal: Goal; kind: Kind; codes:number; weakText:boolean; rows:readonly Item[];
}>;
export type Advice = Readonly<{
  schema: typeof HELFER_VERSION; goal: Goal; detected: Kind; target: Kind|'barcode';
  action: Action; message:string; checkRows: number[]; codes:number; reviewRequired:true;
}>;
const invalid=():never=>{throw Object.assign(Error('HELFER_SIGNALS_INVALID'),{statusCode:400})};
const record=(o:unknown):o is Record<string,unknown>=>!!o && typeof o==='object' && !Array.isArray(o);
function matches<T extends readonly string[]>(items:T,value:unknown):value is T[number]{
  return typeof value==='string' && items.some(item=>item===value);
}
function integer(v:unknown,max:number):v is number{
  return typeof v==='number' && Number.isInteger(v) && v>=0 && v<=max;
}
function readSignals(input:unknown):Signals {
  if(!record(input)||Object.keys(input).some(k=>!['goal','kind','codes','weakText','rows'].includes(k))
    || !matches(goals,input.goal)||!matches(kinds,input.kind)||!integer(input.codes,50)
    ||typeof input.weakText!=='boolean'||!Array.isArray(input.rows)||input.rows.length>100)return invalid();
  const rows:Item[]=[];
  for(const item of input.rows){
    if(!record(item)||Object.keys(item).some(k=>k!=='confidence'&&k!=='ambiguousLetter')
      ||!integer(item.confidence,100)||typeof item.ambiguousLetter!=='boolean')return invalid();
    rows.push({confidence:item.confidence,ambiguousLetter:item.ambiguousLetter});
  }
  if(rows.length && (input.goal!=='cable_table'||input.kind!=='cable_table'))return invalid();
  return {goal:input.goal,kind:input.kind,codes:input.codes,weakText:input.weakText,rows};
}
const labels:Record<Kind,string>={receipt:'Beleg',food:'Lebensmittel',equipment:'Gerät',recipe:'Rezept',ticket:'Ticket',
  unknown:'Dokument',mixed:'Dokument',driving_license:'Führerschein',cable_table:'Kabeltabelle'};
/** Preserve the requested task even if the image carries a second signal. Never confirms an action. */
export class BonniHelferService {
  advise(input:unknown):Advice {
    const {goal,kind,codes,weakText,rows}=readSignals(input);
    const checkRows:number[]=[];
    const result=(target:Advice['target'],action:Action,message:string):Advice=>({
      schema:HELFER_VERSION,goal,detected:kind,target,action,message,checkRows,codes,reviewRequired:true
    });
    if(goal==='cable_table'){
      if(!rows.length)return result('cable_table','retry','Keine Kabelzeile sicher erkannt. Nimm die Tabelle mit beiden Spaltenüberschriften noch einmal auf.');
      rows.forEach((row,i)=>{if(row.confidence<70||row.ambiguousLetter)checkRows.push(i+1)});
      const intro=rows.length===1?'Ich habe eine Kabelzeile erkannt.':'Ich habe '+rows.length+' Kabelzeilen erkannt.';
      return result('cable_table','review',intro+(checkRows.length?' Prüfe die markierten Angaben am Foto.':' Bitte gleiche Nummer und Typ mit dem Foto ab.'));
    }
    if(goal==='driving_license'||(goal==='auto'&&kind==='driving_license')){
      return result('driving_license','guided_scan',kind==='driving_license'?
        'Das sieht nach einem Führerschein aus. Für den Abgleich nutze den geführten Scan in Works.':
        'Der Führerschein ist nicht eindeutig erkennbar. Starte den geführten Scan in Works erneut.');
    }
    if(goal==='barcode'||(goal==='auto'&&kind==='unknown'&&codes>0)){
      if(!codes)return result('barcode','retry','Kein lesbarer Code. Halte den Barcode vollständig und gerade in die Kamera.');
      if(codes>1)return result('barcode','choose','Ich habe '+codes+' Codes gefunden. Wähle den passenden aus.');
      return result('barcode','review','Ein Barcode erkannt. Vergleiche den Code vor der Übernahme.');
    }
    if(goal==='receipt'&&kind!=='receipt')return result('receipt','retry','Der Beleg ist nicht eindeutig erkennbar. Prüfe, ob Kopf und Summe im Bild sind.');
    if(kind==='mixed')return result(kind,'choose','Mehrere Dokumentarten passen. Prüfe die Zuordnung vor der Übernahme.');
    if(kind==='unknown')return result(kind,'retry','Ich konnte die Vorlage nicht zuordnen. Prüfe die Auswahl oder nimm das Dokument erneut auf.');
    const extra=codes===1?' Zusätzlich wurde ein Barcode gefunden.':codes?' Zusätzlich wurden '+codes+' Codes gefunden.':'';
    return result(kind,'review',labels[kind]+' erkannt.'+extra+(weakText?' Die Schrift ist unsicher. Bitte prüfe die Angaben am Original.':' Bitte prüfe die erkannten Angaben.'));
  }
}
export type HelferPort=Readonly<{contractVersion:typeof HELFER_VERSION;advise(input:unknown):Advice}>;
export function createHelferPort(assertActive:()=>void):HelferPort{
  const service=new BonniHelferService();
  return Object.freeze({contractVersion:HELFER_VERSION,advise(input:unknown){
    assertActive();
    return service.advise(input);
  }});
}
