# Core · Einkaufsoriginale und Capturevertrag

Der additive Entwicklungsstand verbindet tatsächliche Core-Archivdateien mit dem vorhandenen isolierten Capture-Parser. Neue Anbieteroperation: `purchasingCapture`, `bonni.capture.purchasing/v1`, exakt extract/detail/retry/cancel, ausschließlich app.stueberlapp. Die ursprünglichen acht Captureangebote bleiben definitionsgleich. Keine Kontor-Rechteausweitung und kein zweiter Parser.

Core `storeFile` benutzt den vorhandenen berechtigten verschlüsselten Upload, inklusive transaktionaler idempotenter Uploadquittung. `readFileBytes` benutzt den vorhandenen berechtigten Download mit Integritätsprüfung/Audit. Akteur und aktuelle Dateirechte stammen aus Core; keine klientische Datei-/Hashmetadatenbehauptung genügt.

Stüberl bindet Originalbytes/Hash/Revision an einen dauerhaften Intake. Capture-Vorschläge bleiben Vorschläge. Freizeichnung bindet zwei unterschiedliche bestätigte Core-Personen; technische Konten und Zweitkonten derselben Person ersetzen keine Vieraugenprüfung. Fachliche Buchungen prüfen das freigezeichnete Original erneut.

Exakte Herkunft, Dateiverträge und Nachweisgrenzen: `verification/purchasing-intake-20261229/UEBERGABE-CAPTURE-ORIGINALE.md`; Sourcehashes in den zugehörigen Patchmanifesten. Kein neuer Listener, kein Trust-Neusignieren und keine Veröffentlichung.
