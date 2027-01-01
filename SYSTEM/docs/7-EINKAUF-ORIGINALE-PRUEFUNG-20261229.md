# Einkaufsoriginale · Prüfstand

| Prüfung | Ergebnis |
|---|---|
| Core Gesamtbuild und typecheck:workspaces | bestanden; fünf exakt belegte Baseline-Optionalfelder minimal korrigiert |
| Core Native-/Archiv-/Capture-Regressionssatz | 43: 42 bestanden, 1 bestehender Unix-Skip, 0 Fehler |
| Capture Backendbuild | bestanden |
| Capture Backendregression | 235: 232 bestanden, 3 bestehende Unix-Skips, 0 Fehler |
| Capture Interfaceerhaltung | 6/6; ursprüngliche acht Angebote exakt plus neuer neunter Vertrag |
| Echte Capturepersistenz und Parserwerkzeuge | 4/4: XML, pdftotext-PDF, eingebettetes CII per pdfdetach, JPG-OCR mit tesseract |
| Strenger Unix-/PostgreSQL-Test | fehlgeschlagen: listen EPERM; ausdrücklich offene Betriebsabnahme |

Die positiven Parserfälle führen denselben gebauten isolierten Worker über echte Child-IPC mit synthetischer widerrufbarer Core-Autorität aus. Tatsächliche frische PostgreSQL, echte Capturemigrationen und Runtime-Rolle; keine injizierten Toolantworten. Die lokale IPC belegt weder produktive Unix-Transportfähigkeit noch Container-/Netzwerkisolation. Vorhandenes tesseract: eng/osd, kein deu.

Die drei Capture-Skips betreffen den echten Unix-Broker-Fork, dessen Timeout und die echte Unix-Client-Serialisierung/Busy-Retry/Cancellation. Exakte Namen, Befehle und vollständige Logs stehen unter `verification/purchasing-intake-20261229/`. Kein Main-Abgleich, da der Zweig nicht vorlag.
