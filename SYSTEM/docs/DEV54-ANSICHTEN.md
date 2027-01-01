# DEV54 – Explorer-Ansichten und Dokumentenablage

Dies ist ein weitergeführter Entwicklungs- und Prüfstand für Bonni Core x. Keine produktive Installation und keine Produktionssignatur.

## Ansichten im XP-Stil

Unter **Ansicht** stehen ausschließlich und in dieser Reihenfolge **Kacheln, Liste, Details**. Bonni behält seine dunklen Farben. Auswahl, vorhandene erlaubte Aktionen und kontobezogene Einstellungen bleiben erhalten; ein Ansichtswechsel verändert keine Dateien.

| Ansicht | Darstellung |
| --- | --- |
| Kacheln | 48-Pixel-Symbol links; Name, Typ und vorhandene Größe rechts in kompakten horizontalen Blöcken. |
| Liste | 16-Pixel-Symbole, 21-Pixel-Zeilen, nur Namen; zuerst nach unten, danach nächste Spalte. Die verfügbare Fensterhöhe bestimmt die Zeilenzahl. |
| Details | 16-Pixel-Symbole und schmale Tabellenzeilen; Spalten Name, Größe, Typ, Geändert am. Fehlende Angaben erscheinen als „—“. |

Die drei Ansichten gelten für Bonni, die gemeinsamen Browser verbundener Laufwerke sowie den gesonderten Beispieldatenadapter. „Ordner neu laden“ und „Ordnerübersicht“ sind aus Ansicht entfernt. Die frühere Berechtigungsanzeige rechts im verbundenen Laufwerk entfällt; tatsächliche Schreibsperren bleiben erhalten.

Der Ordnerbaum verwendet 22-Pixel-Zeilen, 14-Pixel-Symbole und kleine Plus-/Minus-Schalter. Ein Plus lädt ausschließlich den gewünschten Zweig; ein Namensklick öffnet rechts. Abbruch, Kontowechsel, verspätete Antworten und Zyklen werden berücksichtigt. Eigene lokale SVG-Grafiken unterscheiden 16 Dateikategorien einschließlich PDF, ZIP/RAR, Musik, Video, Bilder, Office-Dateien und unbekannten Dateien. Dateiinhalte werden für die Symbolzuordnung weder geladen noch ausgeführt.

Gestalterische Referenzen: [Microsoft List-View-Dokumentation](https://learn.microsoft.com/en-us/windows/win32/controls/list-view-controls-overview), [XP-Shell-Funktionen](https://learn.microsoft.com/en-us/archive/msdn-magazine/2001/november/new-graphical-interface-enhance-your-programs-with-new-windows-xp-shell-features), [Dateitypzuordnung](https://github.com/microsoft/fluentui/blob/master/packages/react-file-type-icons/src/FileTypeIconMap.ts). Keine übernommenen Windows- oder Programm-Logos, keine neue Icon-Laufzeitbibliothek.

## Automatische Dokumentenablage

Im linken Ordnerbaum steht **Dokumentenablage über Arbeitsplatz**. Sie ist eine virtuelle Übersicht bereits berechtigter Bonni-Dateien. Die Originalordner und Dateiinhalte werden weder verschoben noch dupliziert. Diese Ansicht ist vom vorhandenen persönlichen Ordner „Meine Dokumente“ getrennt.

Die sieben Hauptordner heißen automatisch **Dokumente, Bilder, Musik, Videos, Archive, Programme, Sonstiges**. Endung des Originalnamens und MIME-Angaben bestimmen die Kategorie. Unterhalb gruppiert Bonni nach Datum/Jahr. Gibt es mehr als sieben Jahre, entstehen automatisch benannte Jahresbereiche und weitere Ebenen. So hat jeder Ordner auf jeder Ebene höchstens sieben direkte Unterordner; die Anzahl der Dateien wird dadurch nicht begrenzt. Bestehende normale Benutzerordner erhalten kein neues Sieben-Ordner-Limit.

Die Übersicht erlaubt Lesen, Herunterladen und das Kopieren einer einzelnen berechtigten Datei heraus. Erstellen, Einfügen, Hochladen, Umbenennen, Ausschneiden, Verschieben, Löschen und Einreichen sind dort nicht verfügbar. Frontend-Handler prüfen den Modus zusätzlich. Der spezielle Backend-Endpunkt akzeptiert nur GET und prüft die Anmeldung vor Pfad und Methode. Virtuelle Ordner-IDs gelangen nicht in normale Ordnerendpunkte. Der Index liest bestehende Ordner ohne automatische Anlage neuer Benutzerordner.

Jeder Abruf prüft die aktuellen eigenen und freigegebenen Quellordner. Es gibt keinen kontenübergreifenden Indexcache. Der Aufbau ist auf 1000 Quellordner, 5000 Dateien und 15 Sekunden begrenzt; bei Überschreitung erscheint ein Fehler statt einer unvollständigen scheinbar vollständigen Ablage. Das virtuelle Jahrmodell ist auf 24 Ebenen begrenzt.

## Kopieren ohne zweite Datei

**Bearbeiten → Kopieren** merkt sich die ausgewählte Quelldatei ausschließlich im Arbeitsspeicher der aktuellen Desktop-Sitzung. **Einfügen** erzeugt im eigenen beschreibbaren normalen Bonni-Ordner einen persönlichen Metadaten-Verweis. Mehrere offene Fenster derselben Sitzung teilen diese Zwischenablage und erhalten Aktualisierungshinweise. Kontowechsel, Tokenwechsel und Abmeldung verwerfen sie; Zugangsdaten und Dateiinhalte werden darin nicht gespeichert.

Das Backend prüft Quell-Lese-/Kopierrechte und das eigene beschreibbare Ziel erneut. Die Originaldatei und ihr Speicherobjekt bleiben unverändert. Eindeutige Schlüssel, eine transaktionale Grenze von 1000 Verweisen je Konto und Dublettenprüfung begrenzen die Metadaten. Eine Verknüpfung übernimmt keine Berechtigung: Bei Widerruf oder gelöschter Quelle wird sie ausgeblendet; Downloads prüfen weiterhin die ursprüngliche Datei. Das Teilen des Zielordners gibt solche privaten Quellen nicht an Dritte weiter. Die bestehende Kontolöschung entfernt die persönlichen Verweisdaten in ihrer Transaktion.

Dieser Stand unterstützt eine einzelne Datei aus der Dokumentenablage in einen eigenen normalen Bonni-Ordner. Ordnerkopien, Mehrfachauswahl, Ausschneiden, das Entfernen einzelner eingefügter Verweise und Kopieren zwischen Cloud-/USB-/Netzwerkanbietern sind hiermit noch nicht umgesetzt. Die bisherigen getrennten Übertragungsvoraussetzungen aus DEV53 bleiben bestehen.

## Prüfung und Herkunft

- Gesamtbuild und Workspace-Typprüfung bestanden; Backend nach der Freigaben-Korrektur nochmals gebaut.
- 366 Backend-/Core-Tests, 308 Frontend-Tests und 14 Spiegeljournal-Tests bestanden, ohne Fehler oder übersprungene Fälle.
- Getrennte PostgreSQL-Prüfung bestanden: 69 Backend-Regressionsprüfungen, 44 Core-HTTP-Prüfungen und 56 Rechte-/Integrationsprüfgruppen. Die fünf neuen Gruppen prüfen Index ohne Schreibzugriff/Provisionierung, Inhaltsgruppen mit sieben Ordnern pro Ebene, Kopierverweise ohne zusätzliche Speicherobjekte, Widerruf von Quellenrechten und transaktionale Löschung der Verweisdaten.
- 10 Chromium-Prüfgruppen bestanden: alle Ansichten, tatsächliche Spalten-/Symbolgeometrie, kompakter Baum, Menü und Tastatur, Beibehalten der Auswahl, gespeicherte Ansicht, echte Dokumentenablage-Komponenten mit automatisch erzeugten Index-Beispielen und simuliertem Einfügen sowie separater Beispieldatenadapter. Keine Seitenfehler, unerlaubten API-Routen oder externen Browseranfragen.
- Inventar- und Typinventarprüfung bestanden; vorhandene JavaScript-Oberflächen und vorhandene `any`-Typen bleiben als solche ausgewiesen. Das unveränderte Integritätswerkzeug hat ein unsigniertes Payload mit 24985 Laufzeitdateien vorbereitet. Dies ist keine Produktionssignatur.
- Inventarprüfung bestanden. `verify:port` erreicht die Git-Bestandsprüfung und bleibt dort ohne `.git` blockiert; kein neuer Baseline-/main-Abgleich wird bestätigt.
- Reproduzierbare Browserprüfung nach Build/Installation der Entwicklungsabhängigkeiten: `node tools/verify-explorer-browser.mjs`. Ergebnisse und Bilder liegen in `docs/verification/archive-dev54/browser/output`.

Die aktuellen Nachweise stehen unter `docs/verification/archive-dev54`. Die Browserbilder verwenden ausschließlich Beispieldaten; getestet werden die tatsächlichen React-Komponenten und die tatsächliche Indexfunktion. Der simulierte Browser-Kopiervorgang ersetzt keine Backend-Prüfung. Getrennte HTTP-/PostgreSQL-Prüfungen verwenden nur eine temporäre Datenbank und synthetische Dateien im temporären Archiv des Testläufers. Kein Zugriff auf Produktionsdaten, NAS oder Anbieteranmeldungen.

Die 1727 Dateien unter `migration/typescript` bleiben unveränderte Herkunftsreferenz. Ohne Git-Verlauf und bearbeitbaren main-Zweig wird kein neuer main-Abgleich behauptet. Die Funktionsänderung ist in der aktiven x-Linie umgesetzt; die Übernahme in die bearbeitbare bisherige Core-Linie bleibt offen. Frühere Protokolle im Paket gehören zu ihren jeweils dokumentierten Ständen.

Die Produktions-Zertifizierung und Installation sind weiterhin ausstehend. Die sechs Workspace-Manifeste, internen Workspace-Abhängigkeiten und Lock-Datei verwenden konsistent DEV54.
