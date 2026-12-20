# DEV55 – Leere Dokumentenablage mit automatischem Upload-Eingang

Dies ist ein Entwicklungs- und Prüfstand für Bonni Core x. Keine produktive Installation und keine Produktionssignatur.

Die Dokumentenablage beginnt für jedes Konto leer. Ein eigener Upload-Eingang nimmt Dateien per Dateiauswahl oder Ziehen entgegen. Danach erscheinen nur die Kategorien, für die tatsächlich hochgeladene Dateien vorhanden sind: Dokumente, Bilder, Musik, Videos, Archive, Programme und Sonstiges. Bonni verwendet den ursprünglichen Dateinamen und den Dateityp zur Zuordnung; ein geänderter Anzeigename beeinflusst die Kategorie nicht.

Unterhalb gruppiert Bonni nach Jahr und gegebenenfalls automatisch benannten Jahresbereichen. Es bleiben höchstens sieben Hauptordner und sieben direkte Unterordner auf jeder weiteren Ebene. Benutzer legen diese Ordner nicht selbst an. Bestehende allgemeine Bonni-Dateien und Freigaben werden nicht automatisch in diesen eigenen Upload-Eingang aufgenommen. Ihre Originalablage wird nicht verändert.

Nur der Eingang auf der obersten Ebene nimmt Uploads an. Die von Bonni verwalteten Kategorie- und Jahresordner dienen weiterhin dem Lesen, Herunterladen und Herauskopieren. Manuelles Erstellen, Einfügen, Umbenennen, Ausschneiden, Verschieben und Löschen bleibt dort gesperrt. Die vorhandenen XP-Ansichten, der kleine Ordnerbaum und die anderen normalen Dateiablagen bleiben erhalten.

## Speichern und Rechte

Uploads laufen über einen festen authentifizierten Endpunkt. Zielkonto, Quellordner und Kategorie werden serverseitig bestimmt. Im vorhandenen persönlichen Archiv wird die Datei einmal über den bestehenden Speicherweg abgelegt. Die Zugehörigkeit zur Dokumentenablage wird als kontobezogene Metadaten in derselben Datenbanktransaktion wie die Archivdatei erfasst. Scheitert diese Erfassung, greift die vorhandene Rücknahme des Uploads einschließlich des neuen Speicherobjekts. Es entstehen keine zweiten Dateiobjekte für Kategorie- oder Jahresansichten.

Lesen prüft die aktive persönliche Anmeldung und die aktuellen Quellrechte erneut. Nur registrierte Uploads des aktuellen Kontos bilden den Index. Der reine Leseabruf legt keine Benutzerordner oder Dateien an. Zugehörigkeitsdaten werden bei der bestehenden Kontolöschung transaktional entfernt. Die bisherigen Ladegrenzen des Indexes bleiben bestehen; Überschreitungen erzeugen einen Fehler statt still fehlender Dateien.

Der Desktop teilt seine Zwischenablage weiterhin ausschließlich innerhalb der aktuellen Sitzung. Beim Herauskopieren entsteht im eigenen beschreibbaren normalen Bonni-Ordner ein persönlicher Verweis auf die Originaldatei. Frisch hochgeladene Dateien verwenden UUIDs; diese IDs werden neben vorhandenen CUID-Datei-IDs unterstützt. Zielordner verwenden weiterhin ausschließlich ihre bestehenden CUID-IDs. Konto- und Tokenwechsel leeren die Zwischenablage.

Ordnerkopien, Mehrfachkopien, Ausschneiden, das Entfernen einzelner eingefügter Verweise und Transfers zwischen unterschiedlichen Cloud-/USB-/Netzwerkanbietern sind hiermit nicht ergänzt. Die bisherigen Anbieterregistrierungen und Betriebsbedingungen bleiben erforderlich.

## Prüfung und Herkunft

Aktuelle Nachweise werden unter `docs/verification/archive-dev55` abgelegt. Browserbilder verwenden ausschließlich Beispieldaten und die tatsächlichen React-Komponenten. Die Browserantworten für Upload und Kopieren sind simuliert; getrennte HTTP-/PostgreSQL-Prüfungen prüfen die tatsächliche Speicherung mit synthetischen Dateien im temporären Archiv des Testläufers. Produktionsdaten, NAS und echte Anbieterzugänge werden nicht verwendet.

Abschlussprüfung vom 19.12.2026: Gesamtbuild und TypeScript-Prüfung bestanden, 369 Unit-Tests und 316 Frontend-Tests bestanden. Auch Mirror-Journal-Prüfung, vollständige HTTP-/PostgreSQL-Integration und Browserprüfung sind bestanden. Die Integration prüft den leeren Eingang trotz vorhandener Dateien, echte Uploads, Kontotrennung, sieben Ordner pro Ebene und die gemeinsame Rücknahme von Datei und Zuordnung bei einem Datenbankfehler. Der Upload meldet die Kategorie zurück; die Leseansicht enthält darunter die jeweiligen Jahresordner. Kapazitätsfehler der Ablage werden von einer zu großen Einzeldatei unterschieden.

Die bestehenden Betriebsgrenzen bleiben erhalten: standardmäßig höchstens 25 MiB pro Upload und 5.000 registrierte Dateien pro Konto. Diese Dateianzahl ist unabhängig von der Grenze von sieben direkten Ordnern. Nachweise und Grenzen sind in `docs/verification/archive-dev55/README.md` aufgeführt.

Reproduzierbare Browserprüfung nach Gesamtbuild und Installation der Entwicklungsabhängigkeiten: `node tools/verify-explorer-browser.mjs`. Ihre Ergebnisse und Bilder liegen unter `docs/verification/archive-dev55/browser/output`.

Die 1727 Dateien unter `migration/typescript` bleiben unveränderte Herkunftsreferenz. Diese Quellenverteilung enthält keinen Git-Verlauf und keinen bearbeitbaren main-Zweig. Es wird kein neuer main-Abgleich behauptet; die Übernahme in die bearbeitbare bisherige Core-Linie bleibt offen. Frühere Protokolle im Paket gehören zu ihren jeweils dokumentierten Ständen.

Die sechs Workspace-Manifeste, internen Abhängigkeiten, Lock-Datei und API-Versionsangabe verwenden DEV55. Zertifizierung und Installation sind ausstehend.
