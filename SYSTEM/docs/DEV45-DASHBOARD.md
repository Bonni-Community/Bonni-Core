# Bonni Core x DEV45 – gemeinsames persönliches Dashboard

Das persönliche Dashboard wird einmal in Bonni Core bereitgestellt. Alle freigeschalteten Apps können es öffnen. Es benötigt keine installierte StüberlApp. Die vorhandene App-Auswahl und die jeweiligen App-Startansichten bleiben eigenständige Einstiege.

## Bedienung

| Funktion | Umsetzung |
| --- | --- |
| Desktop | Kleine Symbole Computer und Papierkorb; verschiebbare Fenster; Minimieren und Wiederherstellen über die Startleiste |
| Computer | Eine Festplatte und zusätzlich der direkte Eintrag Meine Dokumente |
| Meine Dokumente | Gemeinsame Ansicht der tatsächlich autorisierten persönlichen und bereitgestellten Archivdokumente; kleines Schloss unten rechts am Ordnersymbol |
| Gleicher Ordner | Der direkte Einstieg unter Computer und der Einstieg innerhalb der Festplatte öffnen dieselben Datenquellen |
| Verknüpfungen | Ordner per Kontextmenü auf den Desktop legen; vorhandene freigeschaltete Programme über das Startmenü verknüpfen |
| Eigene Namen | Verknüpfungen persönlich umbenennen; ihre Zielnamen werden dadurch nicht geändert |
| Papierkorb | Hineinziehen entfernt ausschließlich die persönliche Verknüpfung; es wird keine Löschanfrage für Archivdateien, Ordner oder Programme gesendet |
| Hochladen | Dateien in einen geöffneten beschreibbaren Ordner ziehen oder Extras → Daten Update; Datei- und Bytefortschritt anhand abgeschlossener Uploads |
| Herunterladen | Kontextmenü der Datei; zusätzlich vorbereiteter Blob-Export beim Herausziehen in unterstützten Desktop-Chromium-Browsern |
| Einreichen | Datei-Kontextmenü oder Dateidrop auf eine passende App-Verknüpfung; anschließend ausdrückliches Einreichen im Formular |
| Ziele | Nur tatsächlich verfügbare vorhandene Kontor-/Stüberl-Funktionen; Kontor-Status aus den vorhandenen Einreichungen |

Desktop-Verknüpfungen und Anordnung sind nach Core-Ursprung, Organisation und Konto getrennt. Sie werden auf diesem Gerät gespeichert; bei gesperrtem Browserspeicher gilt der ausgewiesene Sitzungsspeicher. Eine geräteübergreifende Synchronisierung ist nicht hinzugefügt worden.

Die Ordnerübersicht kann über Ansicht ausgeblendet werden. Vor/Zurück, Suche, parallele Fenster und die vorhandene Core-Anmeldung werden weiterverwendet. Dokumente aus einem nur lesbaren Archivbereich behalten ihre serverseitigen Zugriffsrechte. Die Ansicht sendet niemals die virtuelle Kennung von Meine Dokumente an eine Archiv-Schreibroute.

## Gemeinsamer App-Einstieg

`/dashboard` öffnet den Desktop; `/my-documents` öffnet denselben Bereich mit Meine Dokumente. Der Core-Modulrahmen stellt allen Apps die Navigation bereit. Ein bestätigter Modulkontext kann `canOpenDashboard` und `canOpenMyDocuments` anzeigen. Die Aktionen `open-dashboard` und `open-my-documents` verwenden dieselben bestehenden Herkunfts-/Sitzungsprüfungen wie andere Modulaktionen. Es werden keine neuen allgemeinen RPC-Rechte vergeben.

Das begleitende StüberlApp-x-DEV38-Paket delegiert seinen Menüpunkt Dokumente an diesen gemeinsamen Core-Einstieg. Es baut keine zweite produktive Dokumentenablage auf.

## Vorhandene Dokumentenwege und Grenzen

Kontor-Einreichungen verwenden die vorhandenen persönlichen Belege und Auslageneinreichungen. Ein unterbrochener Vorgang kann anhand kontogetrennter IDs fortgesetzt werden. Stüberl kann unabhängig von Kontor den vorhandenen Archivbeleg entgegennehmen, wenn installierte App und Mitgliedszugang bestätigt wurden. Die ältere Stüberl-Belegablage liefert keinen Bearbeitungsstatus; dort wird nur die tatsächliche Speicherung bestätigt. Details und Schnittstellentests: `verification/dev45/document-integrations.md`.

Die bestehenden geprüften Quellen enthalten keinen eindeutigen Mitarbeiter-Selbstzugriff auf die Personalakte: Core44 stellt einen geschützten DOCUMENTS-Archivbereich bereit; Kontor132 schützt Personalunterlagen über Mitarbeiter-/Verwaltungsrechte und die vorhandene Datenfreigabe. RessortApp DEV4 liefert eigene Abwesenheiten, aber keine Personalakten-Dokumentenschnittstelle. Deshalb zeigt Meine Dokumente nur tatsächlich vom eigenen Archiv gelieferte Unterlagen. Eine automatische Einbindung sämtlicher Personalaktenunterlagen wird nicht behauptet. Die genaue Zuordnung der gemeinten bestehenden Akte wurde beim Benutzer nachgefragt.

Native Dateidrops aus einer Website auf das Betriebssystem sind browserabhängig. Der Kontextmenü-Download ist der verfügbare allgemeine Weg. Die Browserprüfung prüft Dateitransfers mit synthetischen DataTransfer-/Fetch-Antworten; sie ersetzt keinen physischen PC-/iPad- oder Produktionslauf. Reale Archivänderungen aktualisieren das ausführende Fenster; weitere Fenster lesen beim erneuten Öffnen beziehungsweise Navigieren nach.

## Prüfung und Auslieferung

Ausgeführt wurden vollständiger Core-Bau, Workspace-Typprüfung, die reguläre signierte Unit-/Frontend-Prüfung, gezielte Host-, Dokumenten-, Verknüpfungs- und Browserprüfungen. Der abschließende Prüfbericht liegt unter `verification/dev45/` beziehungsweise im Lieferpaket. In Chromium 159 und WebKit 26 bestehen je 13 gezielte Browserprüfungen der tatsächlichen Core-Komponenten einschließlich des zentralen Rahmens ohne installierte StüberlApp.

Herkunft ist das gespeicherte Core44-Quellarchiv. Dieses Archiv enthält keine `.git`-Historie. Die Herkunfts- und main-Abgleichsprüfungen wurden mit der unveränderten im Core42-Archiv enthaltenen Git-Historie und dem aktuellen Arbeitsbaum ausgeführt. Der dokumentierte main-Stand ist unverändert. Die 1.727 Herkunftsdateien stimmen überein; es wird kein neuer externer main-Abgleich und keine vollständige fachliche Parität behauptet.

Dies ist eine gebaute Entwicklungslieferung. Es wurde kein Produktivserver geändert und kein privater Release-Schlüssel hinzugefügt. Die normale Zertifizierung und der Offline-Integritätsschutz aus DEV44 gelten auch für eine spätere Installation dieser Fassung.
