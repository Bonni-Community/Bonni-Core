import { useEffect, useState } from "react";
import { validArchiveBusiness } from "../../api/documentArchiveApi.js";

/** Only known statuses go to the UI. Never render OCR text, paths or helper diagnostics. */
export function recognitionNotice(result) {
  const meaning = {
    classified: "Bonni Helfer hat die Dokumentart zugeordnet.",
    uncertain: "Die Dokumentart ist unklar. Bitte wähle sie selbst aus.",
    conflict: "Die Hinweise widersprechen sich. Bitte prüfe die Zuordnung.",
    empty: "Kein lesbarer Text gefunden. Bitte wähle die Dokumentart selbst aus.",
    unavailable: "Bonni Helfer ist gerade nicht verfügbar. Du kannst die Dokumentart selbst auswählen.",
    unchanged: "Die bisherige Zuordnung bleibt bestehen.",
    stale: "Die Datei wurde inzwischen geändert. Bitte öffne sie erneut.",
    failed: "Die Prüfung ist fehlgeschlagen. Du kannst die Dokumentart selbst auswählen.",
  };
  return (meaning[result?.outcome] || meaning.failed)
    + (result?.partial ? " Der Inhalt wurde nur teilweise gelesen." : "");
}

export function recognitionSummary(results) {
  if (!results.length) return "";
  if (results.length === 1) return " " + recognitionNotice(results[0]);
  const classified = results.filter(result => result.outcome === "classified").length;
  const partial = results.filter(result => result.partial).length;
  const review = results.filter(result => !["classified", "unchanged"].includes(result.outcome)).length;
  return ` Bonni Helfer hat ${classified} von ${results.length} Dokumenten zugeordnet.`
    + (review ? ` Bitte prüfe ${review} ${review === 1 ? "Zuordnung" : "Zuordnungen"} selbst.` : "")
    + (partial ? ` Nur teilweise gelesen (${partial}).` : "");
}

export async function inspectDocument({ token, file, original, signal, onProgress }) {
  // Loading recognition components must not be a prerequisite for the archive or an upload.
  try {
    const { analyzeArchiveFile } = await import("../../recognition/archiveRecognition.js");
    signal.throwIfAborted();
    const result = await analyzeArchiveFile({ token, file, original, signal, onProgress });
    signal.throwIfAborted();
    if (result?.outcome === "classified") {
      const business = result.business;
      if (!validArchiveBusiness(business) || !business.kind || business.revision !== 1 || business.stueberl || business.kontor) {
        return { outcome: "stale" };
      }
    }
    return result || { outcome: "failed" };
  } catch {
    signal.throwIfAborted();
    return { outcome: "failed" };
  }
}

export function RecognitionProgress({ started }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const update = () => setSeconds(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [started]);
  return <span className="archive-recognition-progress">
    Bonni Helfer prüft den Inhalt … <span aria-hidden="true">{seconds} s</span>
  </span>;
}
