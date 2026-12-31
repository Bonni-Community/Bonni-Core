# Bonni Core 0.1.22-x-DEV58 · Dokumentenablage

StüberlApp Dev41 und KontorApp DEV.137 öffnen beide die persönliche **Dokumentenablage** unter **Arbeitsplatz**. Der zusätzliche Bereich „Papierkram“ aus Stüberl Dev40 entfällt. „Meine Dokumente“ bleibt ein eigener Ordner mit seiner bisherigen Funktion.

## Upload und Zuordnung

1. Im Stüberl-Mitgliederbereich **Mein Stüberl → Dokumentenablage** wählen. In Kontor führt **Meine Unterlagen → Dokumentenablage öffnen** zum selben Ziel.
2. Am Eingang der Ablage eine Datei auswählen, hineinziehen oder fotografieren. Nach einem Einzelupload einer geeigneten Datei ist **Dokumentart und Freigabe** direkt erreichbar. Bei mehreren Dateien jede gewünschte Datei nach dem Upload auswählen. Der Befehl steht auch im Kontextmenü und unter **Extras**.
3. Die Art **Kassenbon**, **Rechnung** oder **Vertrag** prüfen und bei Bedarf ändern. **Keine Zuordnung** stellt die bisherige Einordnung nach Dateityp wieder her. Das Original bleibt dabei erhalten.
4. Eine Datei bleibt bis zur ausdrücklichen Auswahl einer Zielrolle privat. **Jetzt freigeben** macht das Original für alle Berechtigten der gewählten Rolle sichtbar. Für einen Widerruf das jeweilige Häkchen entfernen und speichern. Sind beide Häkchen entfernt, **Freigabe beenden** wählen.

Die Ablage erkennt eindeutige Begriffe im ursprünglichen Dateinamen von PDF-, JPEG-, PNG- und WebP-Dateien. Beispielsweise erscheint „Mietvertrag.pdf“ unter **Dokumente → Verträge** im passenden Jahr, ein fotografierter „Kassenbon.jpg“ unter **Dokumente → Kassenbons**. Bei einem Namen wie „IMG_0421.jpg“ bleibt die Datei in **Bilder**, bis eine Art gewählt wird. Die Zuordnung arbeitet lokal mit dem Namen. Die Ablage übermittelt für den Vorschlag weder Text noch Bilder an Bonni Helfer. Auch ein eindeutiger Treffer gibt keine Datei frei.

Der Ordnerbaum bleibt auf sieben direkte Unterordner pro Ebene begrenzt. Leere Kategorien werden ausgeblendet. Die von Bonni verwalteten Ordner bleiben schreibgeschützt. Die Dokumentart und Leserechte sind Angaben zum Original. Beim Ändern wird der verschlüsselte Dateiinhalt weder kopiert noch umgeschrieben.

## Berechtigungen

| Aufgabe | Voraussetzung |
| --- | --- |
| Eigene Unterlagen hochladen und verwalten | Persönliches Bonni-Konto mit Zugriff auf die zentrale Ablage |
| Stüberl-Freigaben öffnen | Stüberl-Mitgliederzugang und „Stüberl-Auslagen freigeben“ |
| Kontor-Freigaben öffnen | Kontor „Manager“ mit der bestehenden Freigabe für geschützte Organisationsdaten |

Die Empfänger finden die Originale unter **Auslagen prüfen → Freigegebene Unterlagen**. Beide Prüfseiten benötigen den aktiven Kontor-Dienst DEV.137. Für das Hochladen aus dem Stüberl ist kein Kontor-Profil erforderlich. Eine Freigabe gilt für die gesamte berechtigte Rolle. Der Empfänger sieht Anzeigename, Titel, Dateiname, Art, Größe und Freigabezeit und darf eine Kopie herunterladen. Ein Widerruf sperrt neue Abrufe. Kopien, die bereits beim Empfänger liegen, bleiben dort erhalten. Eine Erstattung oder Buchung erfordert weiterhin einen eigenen Vorgang.

Der allgemeine Zugriff auf einen persönlichen Ordner über eine Ordnerfreigabe gewährt keinen direkten Zugriff auf die darin registrierten Originale der Dokumentenablage. Auch ein anderes Konto derselben Person erhält darüber keinen Zugriff. Der Core prüft bei jedem Abruf die Anfrageidentität, die Rolle, das aktive Konto des Hochladenden, die Zugehörigkeit zur Ablage, die Freigabe und die Integrität der Datei. Bei Änderungen der Freigabe während des Lesens schließt er die Ausgabe. Änderungen und Abrufe über die Prüfansicht werden protokolliert.

## Bereitstellung und vorhandene Daten

Zuerst Datenbank, Archivobjekte, Schlüssel und Module sichern. Anschließend den Core DEV58 und die beiden Module Kontor DEV.137 sowie Stüberl Dev41 mit Hub über das übliche Modulverfahren bereitstellen. Test- und Produktivfreigaben bleiben getrennt. Dieses Archiv ist ein unsignierter Entwicklungsstand.

- Die zentrale Ablage verwendet die vorhandenen Tabellen ArchiveFile und SystemSetting. Die Zuordnung ist an Konto und Original-ID gebunden. Der Kontolöschvorgang räumt die zusätzlichen Angaben zusammen mit den bisherigen Archivzuordnungen auf.
- Bestehende Archivdateien werden beim Lesen neu gruppiert. Es entstehen keine automatischen Freigaben. Vorhandene private Dateien in Kontor bleiben im bisherigen Konto und werden weder kopiert noch an Prüfer weitergegeben. Falls ein Altbestand in die zentrale Ablage übernommen werden soll, kann der Eigentümer das Original aus Kontor herunterladen und bewusst neu ablegen.
- Die älteren direkten Freigaben aus Kontor DEV.136 haben in den neuen Prüfansichten keine Wirkung. Die früheren Kontor-Felder bleiben zur Bestandserhaltung im Schema. Die Stüberl-Datenbank bleibt unverändert.
- Diese Anpassung betrifft die aktive x-Linie. Die ältere TypeScript-Referenz im Migrationsverzeichnis bleibt unverändert. Im vorliegenden Quellarchiv fehlt der lokale Git-Zweig main für einen neuen Zweigvergleich.

## Lokale Prüfung

Getestet wurden die Navigation aus beiden Apps, Dateivorschläge, manuelle Korrektur, getrennter Widerruf, parallele Änderungen, der Schutz vor fremden Zugriffsversuchen, allgemeine Ordnerfreigaben, der Abruf während eines Widerrufs und die Protokollierung. Die Tests verwendeten eine isolierte PostgreSQL-Datenbank und synthetische Konten. Der Browserdurchlauf in Chromium prüfte auch die Dateiauswahl für Fotos. Eine physische Kamera, eine Anmeldung mit echter zweiter Sicherheitsstufe und BoCo gehörten nicht zu diesem Test.

Der abschließende Core-Integrationstest nutzte den regulären HTTP-Upload, den verschlüsselten Archivspeicher und die Core-Schnittstelle für den Abruf. Die freigegebene Testrechnung stimmte bytegenau mit dem Original überein. Nach dem Widerruf war der Abruf gesperrt. Beim Umordnen blieben die Datenbankeinträge der Originale und der physische Archivbestand unverändert. Die Testidentität des Empfängers wurde für diesen Test vorgegeben.
