import { useEffect, useId, useRef, useState } from "react";
import DesktopClassicIcon from "./DesktopClassicIcon.jsx";
import { normalizeDesktopPreferences } from "./desktopPreferences.js";
import "./DesktopSettingsPanels.css";

const preferenceKey = value => JSON.stringify(normalizeDesktopPreferences(value));

function usePreferenceDraft(value, onApply, onClose) {
  const initial = normalizeDesktopPreferences(value);
  const externalKey = preferenceKey(value);
  const [draft, setDraft] = useState(initial);
  const [appliedKey, setAppliedKey] = useState(externalKey);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const busy = useRef(false);
  useEffect(() => {
    setDraft(JSON.parse(externalKey)); setAppliedKey(externalKey); setError("");
  }, [externalKey]);
  const dirty = preferenceKey(draft) !== appliedKey;
  async function commit(close) {
    if (busy.current) return;
    if (!dirty) { if (close) onClose?.(); return; }
    if (typeof onApply !== "function") { setError("Die Einstellungen können derzeit nicht gespeichert werden."); return; }
    busy.current = true; setSaving(true); setError("");
    try {
      const next = normalizeDesktopPreferences(draft);
      if (await onApply(next) === false) throw new Error("Not applied");
      setAppliedKey(preferenceKey(next));
      if (close) onClose?.();
    } catch { setError("Die Einstellungen konnten nicht gespeichert werden. Bitte erneut versuchen."); }
    finally { busy.current = false; setSaving(false); }
  }
  return { draft, dirty, saving, error, commit,
    change(key, next) { setError(""); setDraft(current => ({ ...current, [key]: next })); },
    cancel() {
      if (busy.current) return;
      setDraft(JSON.parse(appliedKey)); setError(""); onClose?.();
    } };
}

function PreferenceFooter({ state }) {
  return <>
    {state.error && <p className="desktop-preferences-error" role="alert">{state.error}</p>}
    <footer className="desktop-preferences-footer">
      <button type="submit" className="is-primary" disabled={state.saving}>OK</button>
      <button type="button" disabled={state.saving} onClick={state.cancel}>Abbrechen</button>
      <button type="button" disabled={!state.dirty || state.saving} onClick={() => state.commit(false)}>Übernehmen</button>
    </footer>
  </>;
}

function PreferenceGroup({ title, icon, children }) {
  return <fieldset className="desktop-preferences-group">
    <legend>{title}</legend>
    <div className="desktop-preferences-group__body">
      <DesktopClassicIcon type={icon} className="desktop-preferences-group__icon" />
      <div className="desktop-preferences-group__choices">{children}</div>
    </div>
  </fieldset>;
}

function Choice({ name, value, current, onChange, children, disabled }) {
  return <label className="desktop-preferences-choice">
    <input type="radio" name={name} value={value} checked={current === value} disabled={disabled}
      onChange={() => onChange(value)} />
    <span>{children}</span>
  </label>;
}

export function DesktopSettingsHub({ onOpenSection, iconSize = "small" }) {
  const sections = [["profile", "Profil"], ["display", "Darstellung"], ["language", "Sprachoption"], ["connections", "Verbindungen"]];
  return <nav className="desktop-settings-hub" aria-label="Einstellungen" data-icon-size={iconSize === "medium" ? "medium" : "small"}>
    {sections.map(([key, title]) => <button key={key} type="button" onClick={() => onOpenSection?.(key)}>
      <DesktopClassicIcon type={key} /><span>{title}</span>
    </button>)}
  </nav>;
}

export function DesktopFolderOptions({ value, onApply, onClose }) {
  const state = usePreferenceDraft(value, onApply, onClose);
  const [tab, setTab] = useState("general");
  const id = useId();
  const tabs = [["general", "Allgemein"], ["view", "Ansicht"]];
  return <form className="desktop-preferences-panel" aria-label="Ordneroptionen" aria-busy={state.saving}
    onSubmit={event => { event.preventDefault(); void state.commit(true); }}>
    <div className="desktop-preferences-tabs" role="tablist" aria-label="Ordneroptionen Bereiche"
      onKeyDown={event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? "general" : event.key === "End" ? "view" : tab === "general" ? "view" : "general";
        setTab(next); event.currentTarget.querySelector(`[data-preference-tab="${next}"]`)?.focus();
      }}>
      {tabs.map(([key, title]) => <button key={key} type="button" role="tab" id={`${id}-tab-${key}`}
        data-preference-tab={key} aria-controls={`${id}-panel-${key}`} aria-selected={tab === key}
        tabIndex={tab === key ? 0 : -1} onClick={() => setTab(key)}>{title}</button>)}
    </div>
    <div className="desktop-preferences-body" role="tabpanel" id={`${id}-panel-${tab}`} aria-labelledby={`${id}-tab-${tab}`}>
      {tab === "general" ? <>
        <PreferenceGroup title="Ordner durchsuchen" icon="browse">
          <Choice name={`${id}-folder`} value="same" current={state.draft.folderMode} disabled={state.saving}
            onChange={next => state.change("folderMode", next)}>Jeden Ordner im selben Fenster öffnen</Choice>
          <Choice name={`${id}-folder`} value="new" current={state.draft.folderMode} disabled={state.saving}
            onChange={next => state.change("folderMode", next)}>Jeden Ordner in einem eigenen Fenster öffnen</Choice>
        </PreferenceGroup>
        <PreferenceGroup title="Auswählen von Elementen" icon="select">
          <Choice name={`${id}-open`} value="single" current={state.draft.openMode} disabled={state.saving}
            onChange={next => state.change("openMode", next)}>Öffnen durch Einfachklick</Choice>
          <Choice name={`${id}-open`} value="double" current={state.draft.openMode} disabled={state.saving}
            onChange={next => state.change("openMode", next)}>Öffnen durch Doppelklick</Choice>
        </PreferenceGroup>
        <PreferenceGroup title="Trennzeichen für Verzeichnisse" icon="path">
          <Choice name={`${id}-separator`} value="/" current={state.draft.pathSeparator} disabled={state.saving}
            onChange={next => state.change("pathSeparator", next)}>Slash (/)</Choice>
          <Choice name={`${id}-separator`} value={"\\"} current={state.draft.pathSeparator} disabled={state.saving}
            onChange={next => state.change("pathSeparator", next)}>Backslash ({"\\"})</Choice>
        </PreferenceGroup>
      </> : <>
        <PreferenceGroup title="Ordnerbereich" icon="folder">
          <label className="desktop-preferences-choice"><input type="checkbox" checked={state.draft.showFolderTree}
            disabled={state.saving} onChange={event => state.change("showFolderTree", event.target.checked)} />
            <span>Ordnerbereich anzeigen</span></label>
        </PreferenceGroup>
        <PreferenceGroup title="Symbolgröße" icon="display">
          <Choice name={`${id}-icons`} value="small" current={state.draft.iconSize} disabled={state.saving}
            onChange={next => state.change("iconSize", next)}>Kleine Symbole</Choice>
          <Choice name={`${id}-icons`} value="medium" current={state.draft.iconSize} disabled={state.saving}
            onChange={next => state.change("iconSize", next)}>Mittlere Symbole</Choice>
        </PreferenceGroup>
      </>}
    </div>
    <PreferenceFooter state={state} />
  </form>;
}

export function DesktopDisplaySettings({ value, onApply, onClose }) {
  const state = usePreferenceDraft(value, onApply, onClose);
  const id = useId();
  return <form className="desktop-preferences-panel" aria-label="Darstellung" aria-busy={state.saving}
    onSubmit={event => { event.preventDefault(); void state.commit(true); }}>
    <div className="desktop-preferences-body">
      <PreferenceGroup title="Startleiste" icon="display">
        <label className="desktop-preferences-field" htmlFor={`${id}-height`}>Leistenhöhe
          <select id={`${id}-height`} value={state.draft.taskbarHeight} disabled={state.saving}
            onChange={event => state.change("taskbarHeight", Number(event.target.value))}>
            <option value={32}>32 Pixel</option><option value={36}>36 Pixel</option><option value={40}>40 Pixel</option>
          </select>
        </label>
        <label className="desktop-preferences-choice"><input type="checkbox" checked={state.draft.taskbarLabels}
          disabled={state.saving} onChange={event => state.change("taskbarLabels", event.target.checked)} />
          <span>Beschriftungen in der Taskleiste anzeigen</span></label>
      </PreferenceGroup>
      <PreferenceGroup title="Symbole" icon="folder">
        <Choice name={`${id}-size`} value="small" current={state.draft.iconSize} disabled={state.saving}
          onChange={next => state.change("iconSize", next)}>Kleine Symbole</Choice>
        <Choice name={`${id}-size`} value="medium" current={state.draft.iconSize} disabled={state.saving}
          onChange={next => state.change("iconSize", next)}>Mittlere Symbole</Choice>
      </PreferenceGroup>
    </div>
    <PreferenceFooter state={state} />
  </form>;
}

export function DesktopLanguageSettings({ value, onApply, onClose }) {
  const state = usePreferenceDraft(value, onApply, onClose);
  const id = useId();
  const date = new Intl.DateTimeFormat(state.draft.locale, { dateStyle: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(2026, 0, 31, 12)));
  const number = new Intl.NumberFormat(state.draft.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(1234.5);
  return <form className="desktop-preferences-panel" aria-label="Sprachoption" aria-busy={state.saving}
    onSubmit={event => { event.preventDefault(); void state.commit(true); }}>
    <div className="desktop-preferences-body">
      <PreferenceGroup title="Sprache und Formate" icon="language">
        <Choice name={`${id}-locale`} value="de-DE" current={state.draft.locale} disabled={state.saving}
          onChange={next => state.change("locale", next)}>Deutsch (Deutschland)</Choice>
        <Choice name={`${id}-locale`} value="en-GB" current={state.draft.locale} disabled={state.saving}
          onChange={next => state.change("locale", next)}>Englisch (Großbritannien)</Choice>
      </PreferenceGroup>
      <section className="desktop-preferences-format" aria-label="Datums- und Zahlenformat" aria-live="polite">
        <h3>Datums- und Zahlenformat</h3>
        <p>Die Auswahl gilt für Datums- und Zahlenangaben im Arbeitsplatz.</p>
        <dl><div><dt>Datum</dt><dd>{date}</dd></div><div><dt>Zahl</dt><dd>{number}</dd></div></dl>
      </section>
    </div>
    <PreferenceFooter state={state} />
  </form>;
}
