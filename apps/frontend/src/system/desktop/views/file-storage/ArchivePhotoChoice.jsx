import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./ArchivePhotoChoice.css";

const notes = {
  waiting: "Die PDF wird nach den anderen Fotos vorbereitet.",
  working: "PDF wird auf diesem Gerät erstellt …",
  oversize: "Die PDF ist größer als 25 MB. Du kannst das Originalfoto einzeln hochladen.",
  failed: "Das Foto konnte nicht umgewandelt werden. Du kannst das Original hochladen.",
};

function PhotoPreview({ photo, onClose }) {
  const dialog = useRef(null);
  const canvas = useRef(null);
  const title = useId();
  const region = useId();
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(false);
  const [state, setState] = useState("loading");
  const source = page === 1 ? photo.preview : photo.reference;
  const label = page === 1 ? "Scan" : "Originalfoto";

  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    const target = canvas.current;
    let active = true;
    // Load only the selected page. No external viewer, object URLs or retained bitmaps.
    async function draw() {
      const bitmap = await createImageBitmap(source, {imageOrientation:"from-image"});
      try {
        if (!active) return;
        target.width = bitmap.width;
        target.height = bitmap.height;
        const context = target.getContext("2d", {alpha:false});
        context.fillStyle = "#fff";
        context.fillRect(0, 0, target.width, target.height);
        context.drawImage(bitmap, 0, 0);
        setState("ready");
      } finally {
        bitmap.close();
      }
    }
    draw().catch(() => { if (active) setState("error"); });
    return () => {
      active = false;
      target.width = target.height = 0;
    };
  }, [source, page]);

  function selectPage(number) {
    if (number === page) return;
    setState("loading");
    setZoom(false);
    setPage(number);
  }

  function closePreview() {
    dialog.current.close();
    onClose();
  }

  return createPortal(
    <dialog ref={dialog} className="archive-photo-preview" aria-labelledby={title}
      onCancel={event => { event.preventDefault(); closePreview(); }}
      onKeyDown={event => event.stopPropagation()}>
      <header>
        <h2 id={title}>PDF-Vorschau</h2>
        <button type="button" disabled={state !== "ready"} onClick={() => setZoom(value => !value)}>
          {zoom ? "Einpassen" : "100 %"}
        </button>
        <button type="button" onClick={closePreview}>Schließen</button>
      </header>
      <div className="archive-photo-pages" role="group" aria-label="PDF-Seite auswählen">
        <button type="button" aria-controls={region} aria-pressed={page === 1} onClick={() => selectPage(1)}>1 · Scan</button>
        <button type="button" aria-controls={region} aria-pressed={page === 2} onClick={() => selectPage(2)}>2 · Originalfoto</button>
      </div>
      <div key={page} id={region} className={zoom ? "archive-photo-page is-zoomed" : "archive-photo-page"}
        tabIndex={0} role="region" aria-label={`Seite ${page} von 2 · ${label}`}>
        {state === "loading" && <span role="status">Vorschau wird geladen …</span>}
        {state === "error" && <span role="alert">Diese Seite konnte nicht geladen werden.</span>}
        <canvas ref={canvas} hidden={state !== "ready"} role="img" aria-label={`${photo.pdf.name} · Seite ${page} · ${label}`} />
      </div>
      <p>{page === 2 ? "Auf Seite 2 siehst du die vollständige Aufnahme in Originalauflösung." : photo.searchable
        ? "Die Texterkennung kann sich irren. Prüfe Beträge und Nummern am Originalfoto auf Seite 2."
        : "Beide Seiten enthalten nur Bilder. Der Text lässt sich nicht markieren oder kopieren."}</p>
    </dialog>, document.body);
}

export default function ArchivePhotoChoice({ entry, disabled, onChoose, formatSize }) {
  const trigger = useRef(null);
  const description = useId();
  const [previewOpen, setPreviewOpen] = useState(false);
  const photo = entry.photo;
  if (!photo) return null;
  const { original, pdf, status } = photo;
  if (status !== "ready" || !pdf) {
    return <div className="archive-photo-choice" role="status">{notes[status] || notes.failed}</div>;
  }
  const asPdf = entry.file === pdf;
  const difference = Math.abs(original.size - pdf.size);
  const percent = Math.floor(difference * 100 / original.size);
  const amount = percent ? percent + " %" : formatSize(difference);
  const comparison = !difference ? "gleich groß" : amount + (pdf.size < original.size ? " kleiner" : " größer");
  return (
    <div className="archive-photo-choice">
      <div className="archive-photo-options" role="group" aria-label={"Dateiformat für " + original.name}>
        <button type="button" aria-pressed={!asPdf} disabled={disabled} onClick={() => onChoose(false)}>
          <span>{!asPdf && <span aria-hidden="true">✓ </span>}Original</span><span>{formatSize(original.size)}</span>
        </button>
        <button type="button" aria-pressed={asPdf} aria-describedby={description} disabled={disabled} onClick={() => onChoose(true)}>
          <span>{asPdf && <span aria-hidden="true">✓ </span>}PDF · 2 Seiten</span><span>{formatSize(pdf.size)}</span>
        </button>
      </div>
      <span id={description}>Seite 1 zeigt den Scan, Seite 2 das Foto in voller Auflösung.
        {photo.reference?.type === "image/jpeg" && " Die PDF kann Standortdaten aus dem JPEG enthalten."}
      </span>
      <div className="archive-photo-result">
        <span role="status">PDF {comparison} · {photo.searchable ? "Text durchsuchbar" : "Nur Bild"}</span>
        {photo.preview && photo.reference && <button type="button" ref={trigger} aria-haspopup="dialog" disabled={disabled}
          onClick={() => setPreviewOpen(true)}>Vorschau</button>}
      </div>
      {previewOpen && !disabled && <PhotoPreview photo={photo} onClose={() => { setPreviewOpen(false); trigger.current?.focus(); }} />}
    </div>
  );
}
