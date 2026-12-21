# Automatisch einsortieren mit Bonni Helfer

Bonni Core 0.1.22-x-DEV59 und Bonni Helfer 0.0.1-x-DEV4 ergänzen die persönliche Dokumentenablage. StüberlApp Dev41 und KontorApp DEV.137 öffnen dieselbe Ablage im Mitgliederbereich. Beide App-Pakete können weiterverwendet werden.

## So funktioniert es

1. Im Mitgliederbereich die Dokumentenablage unter „Arbeitsplatz“ öffnen und ein PDF oder Foto hochladen. Auch das Hineinziehen einer Datei startet die Prüfung.
2. Nach dem Speichern liest der Browser den Inhalt. Bei eindeutigen Merkmalen erscheint das Original unter „Dokumente“ im Ordner „Kassenbons“, „Rechnungen“ oder „Verträge“. Die Anzeige nennt bei Bedarf, ob nur ein Teil gelesen wurde.
3. Über „Dokumentart und Freigabe“ die Einordnung prüfen, ändern oder auf „Keine Zuordnung“ setzen. Bei einer älteren, noch nicht fest zugeordneten Datei startet „Inhalt prüfen“ die Erkennung. Die Ablage durchsucht den Bestand bei einem Update nicht automatisch.
4. Eine neue Datei ist privat. Bei Bedarf die passende Rolle für Stüberl, Kontor oder beide auswählen und die Freigabe bestätigen. Berechtigte sehen den Namen der einreichenden Person und können das Original herunterladen. Nach einem Widerruf entfällt dieser Zugriff. Bereits heruntergeladene Kopien bleiben beim Empfänger.

## Woran Bonni Helfer die Art erkennt

| Zielordner | Typische Hinweise im selben Dokumentabschnitt |
| --- | --- |
| Kassenbons | Kassenangabe, Bonnummer, Summe und Zahlungsart |
| Rechnungen | Rechnungsnummer, Leistungsdatum, Rechnungsbetrag und Zahlungsziel |
| Verträge | Vertragsparteien, Vertragsgegenstand, Paragrafen und Laufzeit |

Bonni Helfer kombiniert mehrere Merkmale auf einer Seite. Eine einzelne Erwähnung reicht gewöhnlich nicht aus. Bei widersprüchlichen Dokumentarten, unleserlichen Seiten oder schwachen Hinweisen bleibt die feste Zuordnung offen. Ein vorläufiger Vorschlag anhand des Dateinamens aus DEV58 kann weiter angezeigt werden. Eine klare Inhaltszuordnung hat Vorrang. Ein einzelnes PDF wird als Einheit behandelt. Einzelne Dokumente lassen sich am zuverlässigsten getrennt hochladen.

## Grenzen und Datenschutz

- Die deutschsprachige Erkennung unterstützt PDF, JPEG, PNG und WebP bis 25 MiB. Eine kleinere Uploadgrenze des Servers gilt weiterhin. Der Browser liest höchstens die ersten vier PDF-Seiten und davon maximal zwei als Bild. Er verarbeitet bis zu 16.384 Zeichen pro Seite und Bilder bis 32 Megapixel. Schlechte Scans, verschlüsselte PDFs und ungewöhnliche Vorlagen können eine manuelle Auswahl erfordern.
- Das Original wird einmal in der persönlichen Ablage gespeichert. Der Browser liest eine vorhandene PDF-Textebene direkt oder nutzt bei Fotos und Scans die mitgelieferte deutsche Texterkennung. Für diese Prüfung gibt es keinen externen OCR-Dienst und keinen Aufruf eines Sprachmodells. Die vorhandene Capture-Auswertung bleibt unabhängig.
- Für die Erkennung erhält der Core pro Seite eine Merkmalszahl und die Ausgangsversion. Der Helfer wertet diese Zahlen regelbasiert aus. Er erhält für die Zuordnung weder Originaldatei noch OCR-Text. Die Merkmale lassen Rückschlüsse auf die Dokumentart zu. Die Zuordnung speichert nur den Status beim Original und erzeugt einen Prüfeintrag ohne Text und Merkmalszahlen.
- Die Zuordnung erteilt keine Rechte und löst keine Erstattung oder Buchung aus. Bei gleichzeitigen Änderungen schützt der Core bereits gespeicherte Freigaben und manuelle Entscheidungen. Auch „Keine Zuordnung“ gilt als Entscheidung.
- Ist der Helfer nicht aktiv, scheitert die Texterkennung oder fehlt eine eindeutige Antwort, bleibt ein erfolgreicher Upload erhalten. Nach einer Unterbrechung kann die Ablage anhand der Uploadbestätigung fortsetzen.

## Bereitstellung

Die Pakete sind Entwicklungsstände ohne Produktionssignatur. Zuerst den Core DEV59 und anschließend das Helfer-Add-on DEV4 über den vorgesehenen Freigabe- und Installationsweg einspielen und aktivieren. Für die Erkennung ist keine Datenbankmigration nötig. Die lokale Modellkonfiguration für Capture kann unverändert bleiben.

Die Schnittstelle `bonni.document-classification/v1` ist in der Datei `DOKUMENTENERKENNUNG-DEV4.md` des Add-ons beschrieben. Die Hinweise zu PDF.js und den deutschen Sprachdaten liegen in `apps/frontend/public/notices`.

## Lokale Prüfung

- Die gebaute Oberfläche lief in Chromium mit den ausgelieferten PDF- und OCR-Dateien, dem Core-Router und dem echten Helfer DEV4. Für diesen Durchlauf wurden Testidentitäten und ein verschlüsselter Speicher im Arbeitsspeicher verwendet. Alle zehn synthetischen Testdateien hatten neutrale Namen. Drei Text-PDFs, zwei gescannte PDFs und zwei gedrehte JPEG-Fotos landeten in den erwarteten Ordnern. Zwei Einladungen blieben offen. Ein PDF mit Rechnung und Vertrag ergab einen Konflikt. Es gab zehn Originale, keine automatische Freigabe und keinen externen Abruf des Browsers. Das ist eine Funktionsprüfung. Die Trefferquote bei echten Belegen ist noch offen.
- Ein getrennter Test mit temporärem PostgreSQL, echten HTTP-Anfragen und einer nachgebildeten Helferantwort prüfte Speicherung, Kontozuordnung, Zugriffssperren, konkurrierende Änderungen und das Abschalten des Add-ons. Die Tests in `tests/document-archive-roles.test.ts` prüfen zusätzlich eine manuelle Änderung während der Bearbeitung sowie Antworten mit unerlaubten Freigabefeldern.
- Im bestehenden SMB-Test wurde die Prüfung des Schalters `-f` auf ein eigenständiges Argument eingegrenzt. Ein zufällig erzeugter Dateiname konnte bisher denselben Text enthalten und einen Fehlalarm auslösen. Der SMB-Client blieb unverändert.
- Die Änderungen betreffen die aktive x-Linie. Das Quellarchiv enthält keinen lokalen Git-Zweig main für einen neuen Zweigvergleich. Die historische TypeScript-Referenz bleibt unverändert. Eine Installation auf BoCo oder ein Test mit privaten Dokumenten wurde nicht durchgeführt.
