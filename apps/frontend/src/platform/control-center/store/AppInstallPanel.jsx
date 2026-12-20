import {forwardRef,useEffect,useImperativeHandle,useState} from 'react';
import {apiRequest} from '../../../system/api/apiClient.js';
import {distributionInstallRequest,distributionPackageIdentity} from './distributionPackage.js';
const base='/api/update/apps';
const inboxIntervalMs = 30_000;

const packageErrors = {
  APP_INBOX_CORE_PACKAGE: 'Bonni-Core-Paket. Verwende den Core-Update-Weg deiner Installation.',
  APP_INBOX_FILENAME_UNRECOGNIZED: 'Hier werden veröffentlichte, signierte App- und Add-on-ZIPs mit ihrem ursprünglichen Dateinamen eingelesen.',
  APP_MANIFEST_INVALID: 'Im ZIP fehlt ein gültiges Manifest für die Paketinstallation.',
  ENOENT: 'Im ZIP fehlt eine erforderliche Paketdatei oder der Core kennt die passenden Vertrauensschlüssel noch nicht.',
  APP_PACKAGE_INVALID: 'Dieses ZIP konnte nicht als Installationspaket geprüft werden.',
  APP_SIGNATURE_INVALID: 'Die Paketsignatur konnte nicht bestätigt werden.',
  APP_TRUST_MISSING: 'In diesem Core fehlen die passenden vertrauenswürdigen Paketschlüssel.',
  APP_CORE_TOO_OLD: 'Für diese App ist eine neuere Bonni-Core-Version erforderlich.',
  APP_COMPATIBILITY_UNAVAILABLE: 'Die Kompatibilität konnte nicht geprüft werden. Bitte die Pakete erneut prüfen.',
  APP_MODULE_MANIFEST_MISSING: 'Im ZIP fehlt das Modulmanifest der App.',
  APP_MODULE_MANIFEST_MISMATCH: 'Das Modulmanifest passt nicht zur signierten App-Version.',
  MODULE_INCOMPATIBLE: 'Dieses Paket ist mit dem laufenden Bonni Core oder seinen Erweiterungen nicht kompatibel.',
  EACCES: 'Bonni kann die Datei nicht lesen. Prüfe die Leserechte im UPDATE-Ordner.',
};

export function packageErrorMessage(item) {
  if (!item.error) return '';
  if (item.error === 'MODULE_INCOMPATIBLE' && item.compatibility?.reasons?.length) {
    return item.compatibility.reasons.join(' ');
  }
  if (item.error === 'APP_CORE_TOO_OLD' && item.minimumCoreVersion) {
    return `Benötigt Bonni Core ${item.minimumCoreVersion} oder neuer.`;
  }
  return packageErrors[item.error] || `Paketprüfung fehlgeschlagen (${item.error}).`;
}

export function canInstallLocalApp(item) {
  return Boolean(distributionPackageIdentity(item)) && item.signatureVerified && !item.error && ['new', 'update'].includes(item.versionStatus);
}

function latestPackageList(previous, incoming) {
  if (previous.checkedAt && incoming.checkedAt && previous.checkedAt > incoming.checkedAt) return previous;
  return { ...previous, ...incoming, inbox: incoming.inbox ?? previous.inbox };
}

function LocalAppInbox({data, cardFilenames, blocked, message, error, onInstall, children}) {
  const local = data.local || [];
  const packages = [...local.filter(item => !cardFilenames.has(item.filename)), ...(data.ignoredLocal || [])];
  return (
    <section className="store-empty store-local-inbox" aria-labelledby="store-local-inbox-title">
      <h2 id="store-local-inbox-title">Pakete im UPDATE-Ordner</h2>
      {error || data.localError ? <p role="alert">{error || `Der UPDATE-Ordner konnte nicht gelesen werden (${data.localError}).`}</p> : null}
      {message ? <p role="status">{message}</p> : null}
      {children}
      {packages.length ? (
        <ul>
          {packages.map((item) => {
            const versionStatus = item.versionStatus;
            const description = packageErrorMessage(item) || (
              versionStatus === 'installed' ? 'Bereits installiert'
              : versionStatus === 'older' ? 'Eine neuere Ausgabe ist bereits installiert'
              : versionStatus === 'unknown' ? 'Die installierte Version konnte nicht abgefragt werden.'
              : 'Signatur geprüft');
            return (
              <li className="store-local-inbox-row" key={item.filename}>
                <div><strong>{item.filename}</strong><small>{description}</small></div>
                {canInstallLocalApp(item) ? <div className="store-detail-actions"><button type="button" disabled={blocked} onClick={() => onInstall(item, 'offline')}>{versionStatus === 'update' ? 'Aktualisieren' : 'Installieren'}</button></div> : null}
              </li>
            );
          })}
        </ul>
      ) : data.checkedAt && !data.localError && !local.length ? <p>Keine ZIP-Dateien im UPDATE-Ordner gefunden.</p> : null}
    </section>
  );
}

export default forwardRef(function AppInstallPanel({open,onClose,token,onInstalled,onChecked,onOperation,onRefresh,cardFilenames,children},ref) {
  const [data,setData] = useState({ availableUpdates: [] });
  const [repo,setRepo] = useState(null);
  const [savingSource,setSavingSource] = useState(false);
  const [sourceFeedback,setSourceFeedback] = useState(null);
  const [settingsLoadError,setSettingsLoadError]=useState('');
  const [busy,setBusy]=useState(false),[checking,setChecking]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
  const [inboxError,setInboxError]=useState('');
  const blocked=busy||checking;
  useEffect(()=>{onChecked?.(data);},[data,onChecked]);
  useEffect(()=>{onOperation?.({busy:blocked,message,error});},[blocked,message,error,onOperation]);
  useImperativeHandle(ref,()=>({refresh:load,install}));
  async function load() {
    setBusy(true);setError('');setMessage('UPDATE-Ordner und anschließend GitHub werden geprüft …');
    try {
      const next = await apiRequest(base + '/check', { token, method: 'POST', allowFailover: false });
      setData(previous => latestPackageList(previous, next));
      setInboxError('');
      await onRefresh?.();
      setMessage('Prüfung abgeschlossen.');
    }
    catch(e){setError(e.message||'App-Pakete konnten nicht geprüft werden.');setMessage('');}
    finally {setBusy(false);}
  }
  useEffect(()=>{
    if (!token) return;
    const controller = new AbortController();
    const {signal} = controller;
    let refreshing = false;
    setRepo(null);
    setSourceFeedback(null);
    setSettingsLoadError('');
    async function status() {
      try {
        const next=await apiRequest(base+'/check-status',{token,signal});if(signal.aborted)return;
        setChecking(next.checking);
        setRepo(current => current ?? next.repository ?? '');
        setSettingsLoadError('');
        setData(previous=>next.inbox && next.inbox !== previous.inbox ? {...previous,inbox:next.inbox} : previous);
      } catch (failure) {
        if(!signal.aborted) {
          setChecking(false);
          setSettingsLoadError(failure.message||'Prüfstatus konnte nicht geladen werden.');
        }
      }
    }
    async function refreshInbox() {
      if(refreshing)return;
      refreshing=true;
      try {
        const next=await apiRequest(base+'/packages',{token,signal});
        if(signal.aborted)return;
        setData(previous=>latestPackageList(previous,next));
        setInboxError('');
      } catch (failure) {
        if(!signal.aborted)setInboxError(failure.message||'Der UPDATE-Ordner konnte nicht geprüft werden.');
      } finally {
        refreshing=false;
      }
    }
    void refreshInbox();
    void status();
    const inboxTimer=setInterval(refreshInbox,inboxIntervalMs);
    const statusTimer=setInterval(status,15000);
    return ()=>{controller.abort();clearInterval(inboxTimer);clearInterval(statusTimer);};
  },[token]);
  async function save() {
    if (repo === null || savingSource) return;
    setSavingSource(true);
    setSourceFeedback(null);
    try {
      const repository = repo.trim();
      const saved = await apiRequest(base + '/settings', { token, method: 'PUT', body: { repository } });
      setRepo(saved?.repository ?? repository);
      setSourceFeedback({ message: 'Paketquelle gespeichert.' });
    } catch (failure) {
      setSourceFeedback({ message: failure.message || 'Paketquelle konnte nicht gespeichert werden.', error: true });
    } finally {
      setSavingSource(false);
    }
  }
  async function install(item,source) {
    const acceptDevRisk=item.channel==='dev'&&window.confirm('DEV-Version '+item.version+' installieren? Diese Entwicklungsversion ist noch nicht abschließend geprüft und kann Fehler enthalten.');
    if(item.channel==='dev'&&!acceptDevRisk)return;
    setBusy(true);setError('');setMessage('Paket wird geprüft, gesichert und installiert …');
    try {
      const body=distributionInstallRequest(item,source,acceptDevRisk);
      const result=await apiRequest(base+'/install',{token,allowFailover:false,method:'POST',body});
      if(result.ok!==true)throw new Error(result.message||'Installation nicht bestätigt.');
      await onInstalled?.();await load();
      setMessage(result.alreadyInstalled?'Diese Ausgabe ist bereits installiert.':distributionPackageIdentity(item).id+' '+item.version+' wurde installiert und aktiviert.');
    } catch(e){setMessage('');setError(e.message||'Das Paket konnte nicht installiert werden.');}
    finally {setBusy(false);}
  }
  const loadingSource = repo === null;
  const sourceBlocked = loadingSource || savingSource;
  const sourceStatus = savingSource ? 'Paketquelle wird gespeichert …'
    : sourceFeedback?.message ?? (loadingSource ? settingsLoadError || 'Paketquellen werden geladen …' : '');
  const sourceError = sourceFeedback?.error || (loadingSource && !!settingsLoadError);

  return (
    <>
    <LocalAppInbox data={data} cardFilenames={cardFilenames} blocked={blocked} message={message} error={error || inboxError} onInstall={install}>
      {children}
    </LocalAppInbox>
    {open ? (
    <div className="store-settings-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="store-settings-dialog store-app-settings-dialog" role="dialog" aria-modal="true"
        aria-labelledby="store-settings-title" aria-busy={savingSource || (loadingSource && !settingsLoadError)}
        onMouseDown={(event) => event.stopPropagation()}>
        <header className="store-settings-dialog__header">
          <div>
            <p className="store-eyebrow">Store</p>
            <h2 id="store-settings-title">Einstellungen</h2>
            <p>Paketquellen für den Store.</p>
          </div>
          <button type="button" className="store-detail__close" onClick={onClose} aria-label="Einstellungen schließen">×</button>
        </header>

        <form className="store-app-settings-form" onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}>
          <div className="store-app-settings-card">
            <div className="store-settings-field">
              <label htmlFor="store-settings-repository">GitHub-Repository</label>
              <input id="store-settings-repository" value={repo ?? ''} disabled={sourceBlocked}
                onChange={(event) => {
                  setRepo(event.target.value);
                  setSourceFeedback(null);
                }}
                placeholder="Besitzer/Repository" aria-describedby="store-settings-repository-hint" />
              <small id="store-settings-repository-hint">Optionales öffentliches Repository für Online-Pakete.</small>
            </div>
            <div className="store-app-settings-inbox">
              <strong>Lokaler UPDATE-Ordner</strong>
              <code>{data.inbox || 'UPDATE'}</code>
              <small>Der Ordner wird bei geöffneter Store-Seite alle {inboxIntervalMs / 1000} Sekunden geprüft.</small>
              <div className="store-detail-actions">
                <button type="button" disabled={blocked} onClick={load}>Pakete prüfen</button>
              </div>
              {error || message ? <small role={error ? 'alert' : 'status'}>{error || message}</small> : null}
            </div>
          </div>

          <div className="store-detail-actions store-settings-dialog__footer">
            {sourceStatus ? <p className="store-app-settings-feedback" role={sourceError ? 'alert' : 'status'}>{sourceStatus}</p> : null}
            <button type="submit" className="is-primary" disabled={sourceBlocked}>Speichern</button>
          </div>
        </form>
      </section>
    </div>
    ) : null}
    </>
  );
});
