import { useEffect, useMemo, useRef, useState } from "react";
import { createContactsApi } from "./contactsApi.js";
import { RELATIONS, canWriteContacts, contactSections, draftPayload, errorText, hasValue, makeDraft, relationLabel } from "./contactPresentation.js";
import ContactNetwork from "./ContactNetwork.jsx";
import Modal from "./ContactDialog.jsx";
import CsvImportDialog from "./CsvImportDialog.jsx";
import "./contacts.css";

function Avatar({ contact, large = false }) {
  const name = contact?.displayName || [contact?.firstName, contact?.lastName].filter(Boolean).join(" ") || contact?.name || "";
  return <span className={`bc-avatar${large ? " bc-avatar-large" : ""}`} aria-hidden="true">
    {contact?.photo ? <img src={contact.photo} alt="" /> : name ? name.split(/\s+/).slice(0, 2).map(part => part[0]).join("") : <svg viewBox="0 0 64 64"><circle cx="32" cy="22" r="11" /><path d="M10 58c0-22 44-22 44 0" /></svg>}
  </span>;
}
function GroupDialog({ groups, onCreate, onClose }) {
  const [name, setName] = useState(""), [baseKind, setBaseKind] = useState("GUEST");
  const [copyGroupId, setCopyGroupId] = useState(""), [permissions, setPermissions] = useState([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const sources = groups.filter(group => group.baseKind === baseKind);
  return <Modal title="Neue Gruppe" onClose={onClose} busy={busy}>
    <form className="bc-dialog-form" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError("");
      try { await onCreate({ name, baseKind, proposedPermissions: baseKind === "MEMBER" ? permissions : [], ...(copyGroupId ? { copyGroupId } : {}) }); }
      catch (error) { setError(errorText(error)); setBusy(false); }
    }}>
      <label>Name<input data-autofocus required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
      <label>Eigener Benutzerzugang möglich?<select value={baseKind} onChange={event => { setBaseKind(event.target.value); setCopyGroupId(""); }}>
        <option value="GUEST">Nein – Datensätze wie Gäste</option><option value="MEMBER">Ja – Personen wie Mitglieder</option>
      </select></label>
      <label>Aktenvorlage übernehmen<select value={copyGroupId} onChange={event => setCopyGroupId(event.target.value)}>
        <option value="">Standardvorlage</option>{sources.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select></label>
      {baseKind === "MEMBER" && <fieldset><legend>Vorschlag für eine spätere Kontoanlage</legend>
        {[["contacts.read", "Kontakte ansehen"], ["contacts.write", "Kontakte bearbeiten"]].map(([key, label]) => <label className="bc-check" key={key}>
          <input type="checkbox" checked={permissions.includes(key)} onChange={event => setPermissions(previous => event.target.checked ? [...previous, key] : previous.filter(item => item !== key))} />{label}
        </label>)}<p className="bc-hint">Accounts werden separat angelegt und berechtigt. Bestehende Accounts bleiben unverändert.</p>
      </fieldset>}
      {error && <p role="alert" className="bc-error">{error}</p>}
      <button className="bc-primary" type="submit" disabled={busy}>{busy ? "Wird erstellt …" : "Gruppe erstellen"}</button>
    </form>
  </Modal>;
}
function FieldDialog({ existing, fields, onApply, onClose, onConnection, onKindChange, kind }) {
  const [label, setLabel] = useState(existing?.label || ""), [type, setType] = useState(existing?.type || "text");
  const [builtin, setBuiltin] = useState(existing?.builtin), [spacing, setSpacing] = useState(existing?.spacing ?? 16);
  const choices = [["E-Mail", "email", "email"], ["Telefon", "phone", "phone"], ["Geburtsdatum", "date", "birthDate"],
    ["Text", "text"], ["Notiz", "multiline"], ["Datum", "date"], ["Zahl", "number"], ["Webseite", "url"], ["Ja / Nein", "checkbox"]];
  return <Modal title={existing ? "Feld bearbeiten" : "Feld hinzufügen"} onClose={onClose}>
    <form className="bc-dialog-form" onSubmit={event => { event.preventDefault(); onApply({ id: existing?.id || crypto.randomUUID(), label, type, spacing, ...(builtin ? { builtin } : {}) }); }}>
      {!existing && <div className="bc-field-choices">{choices.filter(([, , key]) => !key || !fields.some(field => field.builtin === key)).map(([title, fieldType, key]) => <button type="button" className={label === title ? "bc-selected" : ""} key={title}
        onClick={() => { setLabel(title); setType(fieldType); setBuiltin(key); }}>{title}</button>)}
        <button type="button" onClick={onConnection}>Verbindung</button>
      </div>}
      <label>Bezeichnung<input data-autofocus required maxLength={80} value={label} onChange={event => setLabel(event.target.value)} /></label>
      <label>Abstand nach oben<select value={spacing} onChange={event => setSpacing(Number(event.target.value))}>
        <option value={0}>Direkt darunter</option><option value={16}>Etwas Abstand</option><option value={32}>Mehr Abstand</option>
      </select></label>
      <p className="bc-hint">Diese Änderung gilt für die Aktenvorlage der gesamten Gruppe.</p>
      <button className="bc-primary" type="submit">Übernehmen</button>
      {existing && <button className="bc-danger" type="button" onClick={() => onApply(null)}>Feld aus der Vorlage entfernen</button>}
      {onKindChange && !existing && <label>Kontaktart<select value={kind} onChange={event => onKindChange(event.target.value)}>
        <option value="PERSON">Person</option><option value="FAMILY">Familie</option><option value="ORGANIZATION">Unternehmen / Organisation</option>
      </select></label>}
    </form>
  </Modal>;
}
function ConnectionDialog({ api, draft, onApply, onClose }) {
  const [query, setQuery] = useState(""), [rows, setRows] = useState([]), [target, setTarget] = useState(null);
  const [relation, setRelation] = useState("RELATED_TO:0"), [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api.list({ query, signal: controller.signal }).then(result => { if (!controller.signal.aborted) setRows(result.contacts.filter(row => row.id !== draft.id)); })
      .catch(error => { if (!controller.signal.aborted) setError(errorText(error)); });
    return () => controller.abort();
  }, [api, query, draft.id]);
  return <Modal title="Verbindung hinzufügen" onClose={onClose}>
    <form className="bc-dialog-form" onSubmit={event => {
      event.preventDefault(); if (!target) return;
      const [kind, reverse] = relation.split(":");
      if (draft.connections.some(edge => edge.target.id === target.id && edge.kind === kind && (edge.reverse === (reverse === "1") || ["PARTNER_OF", "RELATED_TO"].includes(kind)))) {
        setError("Diese Verbindung ist bereits vorhanden."); return;
      }
      onApply({ target, kind, reverse: reverse === "1" });
    }}>
      <label>Beziehung<select value={relation} onChange={event => setRelation(event.target.value)}>
        {Object.entries(RELATIONS).flatMap(([key, labels]) => labels.map((label, index) => index && labels[0] === label ? null : <option key={`${key}:${index}`} value={`${key}:${index}`}>{label}</option>))}
      </select></label>
      <label>Kontakt suchen<input data-autofocus value={query} onChange={event => { setQuery(event.target.value); setTarget(null); }} /></label>
      <div className="bc-contact-options">{rows.map(row => <button type="button" className={target?.id === row.id ? "bc-selected" : ""} key={row.id} onClick={() => setTarget(row)}>
        <Avatar contact={row} /><span>{row.displayName}<small>{row.groupName}</small></span>
      </button>)}{!rows.length && <p className="bc-hint">Keine passenden Kontakte.</p>}</div>
      {error && <p role="alert" className="bc-error">{error}</p>}
      <button className="bc-primary" type="submit" disabled={!target}>Verbindung übernehmen</button>
    </form>
  </Modal>;
}
function Value({ field, value }) {
  if (field.type === "checkbox") return <span>{value ? "Ja" : "Nein"}</span>;
  if (field.type === "date") return <span>{new Intl.DateTimeFormat("de-DE", { timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`))}</span>;
  if (field.type === "email") return <a href={`mailto:${value}`}>{value}</a>;
  if (field.type === "phone") return <a href={`tel:${String(value).replace(/[^+\d]/g, "")}`}>{value}</a>;
  if (field.type === "url" && /^https?:\/\//i.test(String(value))) return <a href={value} target="_blank" rel="noopener noreferrer">{value}</a>;
  return <span>{value}</span>;
}
function FieldInput({ field, value, onChange }) {
  if (field.type === "multiline") return <textarea aria-label={field.label} value={value ?? ""} onChange={event => onChange(event.target.value)} maxLength={10000} />;
  return <input aria-label={field.label} type={({ phone: "tel", checkbox: "checkbox" })[field.type] || field.type}
    {...(field.type === "checkbox" ? { checked: Boolean(value) } : { value: value ?? "" })}
    {...(field.type === "number" ? { step: "any" } : {})}
    onChange={event => onChange(field.type === "checkbox" ? event.target.checked : field.type === "number" && event.target.value !== "" ? Number(event.target.value) : event.target.value)} />;
}
async function photoFromFile(file) {
  if (!file || !/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 10 * 1024 * 1024) throw new Error("PHOTO_INVALID");
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 256;
    const scale = Math.max(256 / bitmap.width, 256 / bitmap.height);
    canvas.getContext("2d").drawImage(bitmap, (256 - bitmap.width * scale) / 2, (256 - bitmap.height * scale) / 2, bitmap.width * scale, bitmap.height * scale);
    return canvas.toDataURL("image/jpeg", .78);
  } finally { bitmap.close(); }
}

/** Shared single-page contact UI. Apps can supply an API adapter without copying records. */
export default function ContactsPage({ token, user, api: suppliedApi, editable }) {
  const api = useMemo(() => suppliedApi || createContactsApi(token), [suppliedApi, token]);
  const canWrite = editable ?? canWriteContacts(user);
  const [groups, setGroups] = useState([]), [contacts, setContacts] = useState([]), [cursor, setCursor] = useState(null);
  const [query, setQuery] = useState(""), [selected, setSelected] = useState(null), [draft, setDraft] = useState(null);
  const [originalFields, setOriginalFields] = useState([]), [dialog, setDialog] = useState(null), [network, setNetwork] = useState(false);
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(true), [ready, setReady] = useState(false), [message, setMessage] = useState("");
  const [listVersion, setListVersion] = useState(0), [deletion, setDeletion] = useState(null);
  const [notice, setNotice] = useState("");
  const search = useRef(null), photoInput = useRef(null), openSequence = useRef(0);
  const listSequence = useRef(0), activeList = useRef(null);
  const templateChanged = draft && JSON.stringify(draft.group.template.fields) !== JSON.stringify(originalFields);

  useEffect(() => {
    let cancelled = false;
    setReady(false); setSelected(null); setDraft(null); setDialog(null); setNetwork(false); setMessage("");
    (async () => {
      try {
        if (canWrite) {
          let cursor;
          do { const result = await api.importPeople(cursor); cursor = result.nextCursor; } while (cursor && !cancelled);
        }
        const nextGroups = await api.groups();
        if (!cancelled) setGroups(nextGroups);
      } catch (error) { if (!cancelled) setMessage(errorText(error)); }
      finally { if (!cancelled) setReady(true); }
    })();
    return () => { cancelled = true; openSequence.current++; };
  }, [api, canWrite]);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController(), sequence = ++listSequence.current;
    activeList.current = { sequence, query }; setLoading(true);
    api.list({ query, signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) { setContacts(result.contacts); setCursor(result.nextCursor); }
    }).catch(error => { if (!controller.signal.aborted) setMessage(errorText(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, query, ready, listVersion]);

  async function open(id) {
    const sequence = ++openSequence.current; setBusy(true); setMessage("");
    try { const contact = await api.read(id); if (sequence === openSequence.current) { setSelected(contact); setDraft(null); setDialog(null); setNetwork(false); } }
    catch (error) { if (sequence === openSequence.current) setMessage(errorText(error)); }
    finally { if (sequence === openSequence.current) setBusy(false); }
  }
  async function create() {
    setDialog(null); setNotice("");
    setBusy(true); setMessage("");
    try {
      let group = groups.find(group => group.baseKind === "GUEST");
      if (!group) { group = await api.createGroup({ name: "Gast", baseKind: "GUEST", proposedPermissions: [] }); setGroups(previous => [...previous, group]); }
      setSelected(null); setDraft(makeDraft(null, group)); setOriginalFields(structuredClone(group.template.fields));
    } catch (error) { setMessage(errorText(error)); }
    finally { setBusy(false); }
  }
  function startEditing() {
    setDraft(makeDraft(selected)); setOriginalFields(structuredClone(selected.group.template.fields)); setMessage("");
  }
  function switchGroup(group) {
    if (templateChanged) { setMessage("Speichere zuerst die Änderungen an der Aktenvorlage oder brich die Bearbeitung ab."); setDialog(null); return; }
    const values = { ...draft.values };
    for (const field of group.template.fields) {
      if (!field.builtin) continue;
      const previous = draft.group.template.fields.find(old => old.builtin === field.builtin);
      if (previous) values[field.id] = draft.values[previous.id] ?? "";
    }
    setDraft(previous => ({ ...previous, group: structuredClone(group), values }));
    setOriginalFields(structuredClone(group.template.fields)); setDialog(null);
  }
  async function saveConfirmed() {
    setBusy(true); setMessage("");
    try {
      const result = await api.save(draft.id, draftPayload(draft, originalFields));
      setSelected(result); setDraft(null); setDialog(null); setListVersion(version => version + 1);
      try { setGroups(await api.groups()); } catch { /* Saved contact remains authoritative. */ }
    } catch (error) { setMessage(errorText(error)); setDialog(null); }
    finally { setBusy(false); }
  }
  async function prepareDeletion() {
    setBusy(true); setMessage("");
    try { setDeletion(await api.deletionInfo(draft.id)); setDialog({ type: "delete" }); }
    catch (error) { setMessage(errorText(error)); }
    finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true); setMessage("");
    try {
      await api.remove(draft.id, { expectedRevision: deletion.revision, expectedGroupRevision: deletion.groupRevision });
      setDraft(null); setSelected(null); setDialog(null); setListVersion(version => version + 1);
      setGroups(await api.groups());
    } catch (error) { setMessage(errorText(error)); setDialog(null); }
    finally { setBusy(false); }
  }
  const card = draft || selected;
  const fields = card?.group.template.fields || [];
  const closeDialog = () => setDialog(null);
  return <div className="bonni-contacts" aria-label="Kontaktverwaltung" aria-busy={busy || loading || !ready}>
    {notice && <p role="status" className="bc-notice">{notice}</p>}
    {message && <p role="alert" className="bc-error">{message}</p>}
    {network && selected ? <ContactNetwork contact={selected} api={api} onOpen={open} onBack={() => setNetwork(false)} onError={error => setMessage(errorText(error))} />
      : card ? <form className="bc-contact-card" onSubmit={event => {
        event.preventDefault();
        if (templateChanged) setDialog({ type: "save-template" }); else saveConfirmed();
      }}>
        <div className="bc-card-toolbar">
          {draft ? <><button type="button" className="bc-circle" aria-label="Bearbeitung abbrechen" disabled={busy} onClick={() => { setDraft(null); setMessage(""); }}>×</button>
            <span>{draft.id ? "Bearbeiten" : "Neu"}</span><button type="submit" key="save-contact" className="bc-circle" aria-label="Kontakt speichern" disabled={busy}>✓</button></>
            : <><button type="button" className="bc-back" aria-label="Zur Kontaktliste" disabled={busy} onClick={() => { openSequence.current++; setSelected(null); }}>‹</button>
              <span />{canWrite && <button type="button" key="edit-contact" className="bc-edit" disabled={busy} onClick={event => { event.preventDefault(); startEditing(); }}>Bearbeiten</button>}</>}
        </div>
        <div className="bc-portrait">
          {draft ? <button type="button" className="bc-photo-button" aria-label="Kontaktfoto ändern" onClick={() => photoInput.current.click()}><Avatar contact={card} large /></button> : <Avatar contact={card} large />}
          {draft && <input hidden ref={photoInput} type="file" accept="image/png,image/jpeg,image/webp" onChange={async event => {
            const file = event.target.files?.[0]; event.target.value = ""; if (!file) return;
            try { const photo = await photoFromFile(file); setDraft(previous => ({ ...previous, photo })); }
            catch { setMessage("Bitte wähle ein PNG-, JPEG- oder WebP-Foto mit höchstens 10 MB."); }
          }} />}
          <button type="button" className="bc-group-pill" disabled={!draft || busy} aria-haspopup={draft ? "dialog" : undefined} onClick={() => setDialog({ type: "groups" })}>{card.group.name}</button>
          {draft?.photo && <button className="bc-photo-remove" type="button" onClick={() => setDraft(previous => ({ ...previous, photo: null }))}>Foto entfernen</button>}
        </div>
        <div className="bc-fields">
          {card.kind === "PERSON" ? <div className="bc-base-fields">
            {[['firstName', 'Vorname'], ['lastName', 'Nachname']].filter(([key]) => draft || hasValue(card[key])).map(([key, label]) => <div className="bc-field-row" key={key}>
              <label htmlFor={`bc-${key}`}>{label}</label>{draft ? <input id={`bc-${key}`} autoComplete={key === "firstName" ? "given-name" : "family-name"} maxLength={120} value={draft[key]} onChange={event => setDraft(previous => ({ ...previous, [key]: event.target.value }))} /> : <span>{card[key]}</span>}
            </div>)}
          </div> : <div className="bc-base-fields"><div className="bc-field-row"><label htmlFor="bc-name">Name</label>{draft ? <input required id="bc-name" value={draft.name} maxLength={240} onChange={event => setDraft(previous => ({ ...previous, name: event.target.value }))} /> : <span>{card.name}</span>}</div></div>}
          {fields.filter(field => draft || hasValue(card.values[field.id])).map(field => <div className="bc-field-row bc-custom-field" style={{ marginTop: field.spacing }} key={field.id}>
            {draft ? <button type="button" className="bc-field-label" aria-label={`${field.label}: Vorlage bearbeiten`} onClick={() => setDialog({ type: "field", field })}>{field.label}</button> : <span className="bc-field-label">{field.label}</span>}
            {draft ? <FieldInput field={field} value={draft.values[field.id]} onChange={value => setDraft(previous => ({ ...previous, values: { ...previous.values, [field.id]: value } }))} /> : <Value field={field} value={card.values[field.id]} />}
          </div>)}
          {card.connections.length > 0 && <div className="bc-connections">{card.connections.map((edge, index) => <div className="bc-connection" key={edge.id || `${edge.target.id}:${index}`}>
            <span>{relationLabel(edge)}</span>{draft ? <><strong>{edge.target.displayName}</strong><button type="button" aria-label={`Verbindung zu ${edge.target.displayName} entfernen`} onClick={() => setDraft(previous => ({ ...previous, connections: previous.connections.filter((_, position) => position !== index) }))}>×</button></>
              : <button type="button" disabled={busy} onClick={() => open(edge.target.id)}>{edge.target.displayName}<span aria-hidden="true">›</span></button>}
          </div>)}{!draft && <button type="button" className="bc-network-link" onClick={() => setNetwork(true)}>Netzwerk ansehen</button>}</div>}
          {draft && <button className="bc-add-field" type="button" onClick={() => setDialog({ type: "field" })}><span aria-hidden="true">+</span>Feld hinzufügen</button>}
        </div>
        {draft?.id && <button type="button" className="bc-delete-contact" disabled={busy} onClick={prepareDeletion}>Kontakt löschen</button>}
      </form>
      : <section className="bc-contact-list">
        <div className="bc-search-row"><div className="bc-search"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></svg><input ref={search} aria-label="Kontakte suchen" placeholder="Kontakte suchen" value={query} maxLength={160} onChange={event => setQuery(event.target.value)} /></div>
          {(canWrite || query) && <button className="bc-search-action" aria-label={query ? "Suche löschen" : "Kontakt hinzufügen"} disabled={busy || !ready} onClick={() => { if (query) { setQuery(""); search.current.focus(); } else setDialog({ type: "create-menu" }); }}>{query ? "×" : "+"}</button>}
        </div>
        {!ready || loading ? <p className="bc-empty" role="status">Kontakte werden geladen …</p> : !contacts.length ? <p className="bc-empty">{query ? "Keine passenden Kontakte." : "Noch keine Kontakte."}</p> : null}
        {contactSections(contacts).map(([letter, rows]) => <section key={letter} className="bc-letter-section" aria-label={letter}><h2>{letter}</h2><div className="bc-list-block">{rows.map(contact => <button className="bc-list-row" disabled={busy} key={contact.id} onClick={() => open(contact.id)}><Avatar contact={contact} /><span>{contact.displayName}<small>{contact.groupName}</small></span></button>)}</div></section>)}
        {cursor && !loading && <button className="bc-load-more" disabled={busy} onClick={async () => {
          const current = activeList.current; setBusy(true);
          try { const result = await api.list({ query, cursor }); if (activeList.current === current) { setContacts(previous => [...previous, ...result.contacts.filter(item => !previous.some(old => old.id === item.id))]); setCursor(result.nextCursor); } }
          catch (error) { setMessage(errorText(error)); } finally { setBusy(false); }
        }}>Weitere laden</button>}
      </section>}
    {dialog?.type === "create-menu" && <Modal title="Hinzufügen" onClose={closeDialog}><div className="bc-group-options"><button onClick={create}>Kontakt erstellen</button><button onClick={() => setDialog({ type: "csv" })}>CSV importieren</button></div></Modal>}
    {dialog?.type === "csv" && <CsvImportDialog api={api} groups={groups} onClose={closeDialog} onBusy={setBusy} onImported={async result => {
      setDialog(null); setListVersion(version => version + 1); setNotice(`${result.imported} ${result.imported === 1 ? "Kontakt importiert" : "Kontakte importiert"}.${result.skipped ? ` ${result.skipped} Zeilen ausgelassen.` : ""}`);
      try { setGroups(await api.groups()); } catch { /* Import has already completed. */ }
    }} />}
    {dialog?.type === "groups" && <Modal title="Auswählen" onClose={closeDialog}><div className="bc-group-options">{groups.map(group => <button key={group.id} onClick={() => switchGroup(group)}>{group.name}{group.id === draft.group.id && <span aria-label="Ausgewählt">✓</span>}</button>)}<button onClick={() => setDialog({ type: "new-group" })}>Neue Gruppe</button></div></Modal>}
    {dialog?.type === "new-group" && <GroupDialog groups={groups} onClose={closeDialog} onCreate={async input => { const group = await api.createGroup(input); setGroups(previous => [...previous, group]); switchGroup(group); }} />}
    {dialog?.type === "field" && <FieldDialog existing={dialog.field} fields={fields} kind={draft.kind} onClose={closeDialog}
      onKindChange={!draft.id ? kind => setDraft(previous => ({ ...previous, kind })) : undefined}
      onConnection={() => setDialog({ type: "connection" })} onApply={field => {
        setDraft(previous => ({ ...previous, group: { ...previous.group, template: { ...previous.group.template,
          fields: dialog.field ? previous.group.template.fields.flatMap(old => old.id === dialog.field.id ? field ? [field] : [] : [old]) : [...previous.group.template.fields, field],
        } } })); setDialog(null);
      }} />}
    {dialog?.type === "connection" && <ConnectionDialog api={api} draft={draft} onClose={closeDialog} onApply={edge => { setDraft(previous => ({ ...previous, connections: [...previous.connections, edge] })); setDialog(null); }} />}
    {dialog?.type === "save-template" && <Modal title="Aktenvorlage speichern?" onClose={closeDialog} busy={busy}><p>Die neuen Felder und Abstände gelten für alle Kontakte der Gruppe „{draft.group.name}“.</p><div className="bc-dialog-actions"><button onClick={closeDialog} disabled={busy}>Zurück</button><button className="bc-primary" onClick={saveConfirmed} disabled={busy}>Speichern</button></div></Modal>}
    {dialog?.type === "delete" && <Modal title="Kontakt löschen?" onClose={closeDialog} busy={busy}><p>Die Kontaktakte von „{selected.displayName}“ wird gelöscht.</p>{deletion.deleteGroup && <p>Dies ist der letzte Kontakt in „{deletion.groupName}“. Die Gruppe wird ebenfalls gelöscht.</p>}<p className="bc-hint">Verknüpfte Accounts und die bestehende Mitgliedsverwaltung bleiben erhalten.</p><div className="bc-dialog-actions"><button onClick={closeDialog} disabled={busy}>Abbrechen</button><button className="bc-danger" onClick={remove} disabled={busy}>Löschen</button></div></Modal>}
  </div>;
}
