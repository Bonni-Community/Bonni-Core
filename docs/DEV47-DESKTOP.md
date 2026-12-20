# Gemeinsamer Desktop · DEV47

Stand: 19. Dezember 2026. Lokaler Quell- und Baustand zur Prüfung vor einer Installation. Keine Produktionssignierung, keine Änderung auf BoCo.

## Bedienung

Der gemeinsame persönliche Desktop öffnet aus Core und aus dem Stüberl-Mitgliederbereich dieselbe Oberfläche. „Arbeitsplatz“ enthält die vorhandene Dateiablage. Fenster lassen sich an der Titelleiste verschieben, an acht Rändern/Ecken skalieren, überlagern und nebeneinander anordnen. Das aktive Fenster erscheint oben. Minimierte Fenster bleiben in der schmalen Startleiste; Maximieren und Wiederherstellen erhalten die vorherige Größe und Position. Dasselbe gilt für Core-eigene Docker-Programmfenster.

Start enthält Programme, Einstellungen, Store und Abmelden. Die Programme stammen aus echten Berechtigungen und dem freigegebenen Docker-Katalog. Store trennt die Auswahl von Software und deren Aktualisierungen. Ohne aktiviertes Add-on, Rechte, verfügbaren Runner oder zertifiziertes Programmpaket erscheint kein erfunden installiertes Thunderbird. Ein Rechtsklick auf die Startleiste öffnet ihre Darstellungseinstellungen.

Einstellungen ist ein eigenes Fenster mit kleinen selbst erstellten Icons für Profil (eine Person), Darstellung, Sprachoption und Verbindungen. Profil verwendet die gemeinsame Core-Benutzerakte. Sprachoption bietet derzeit deutsche/englische Datums- und Zahlenformate; eine vollständige Übersetzung sämtlicher App-Oberflächen ist damit nicht eingeführt. Verbindungen öffnet den vorhandenen Verbindungsdialog.

Extras → Ordneroptionen enthält nur Allgemein und Ansicht. Allgemein bietet Ordner im selben/eigenen Fenster, Öffnen durch Einfach-/Doppelklick sowie Slash oder Backslash als Verzeichnistrennzeichen. Der kleine Auswahl-Icon ist enthalten. Favoriten/Alle Ordner/automatisches Erweitern, Suchen, Unterstreichungsoptionen und Standardwerte entfallen. Ansicht steuert Ordnerbereich und Symbolgröße. OK, Abbrechen und Übernehmen haben tatsächliche getrennte Wirkung. Die Suchleiste im Arbeitsplatz bleibt vorhanden.

Die drei Sidebar-Schalter verbergen, verkleinern oder vergrößern die Leiste. Nach dem Verbergen bleibt ein Wiederherstellen-Knopf erreichbar. Im Desktop-Profilmenü stehen Einstellungen und Dokumente vor einem Trennstrich, darunter Portal und Ausloggen.

## Speicherung und Befugnisse

Persönliche Browser-Einstellungen werden nach Ursprung, Core, Organisation und Konto getrennt; Token, Grants und Dateiinhalte werden dort nicht gespeichert. Bei gesperrtem Browser-Speicher funktionieren die Schalter für die laufende Sitzung. Slash/Backslash ändert nur die Darstellung, keine Anbieter-, Datei- oder Ordner-IDs. Datei- und Programmeingriffe verwenden die bestehenden geprüften APIs. Der Core behält die Programm-Anmeldung; das Programmfenster erhält keinen Core-Bearer. Eigentümer-/Tokenwechsel beendet den zugehörigen Fensterhost.

Der Store benötigt für persönliche Softwareupdates Docker DEV.8. Änderungen am aktiven Container oder am persönlichen Profil werden nicht über eine generische Browser-Docker-Schnittstelle erlaubt. Cloud-Beispiele des vorhandenen Vorschauadapters bleiben als Vorschau gekennzeichnet. Diese Lieferung stellt keine neuen produktiven OneDrive-/Nextcloud- oder anderen Cloud-Verbindungen her und bestätigt keinen echten Mailbetrieb.

## Herkunft und Prüfung

Basis ist Bonni-Core-0.1.22-x-DEV46.zip. Die eingefrorene Herkunftsreferenz migration/typescript mit 1.727 Dateien bleibt bytegleich. Die aktuelle x-Linie verwendet React/JavaScript im Frontend und TypeScript/NestJS/Fastify im Backend. Der separate main-Git-Zweig ist in den bereitgestellten ZIP-Dateien nicht enthalten. Die Git-abhängigen Prüfungen verify:baseline, verify:port und sync:check sind deshalb blockiert; der dokumentierte main-Abgleich wird nicht vorgerückt oder als neu geprüft ausgegeben.

Lokaler Gesamtbau, Workspace-Typprüfung, Integritäts-Testlauf, Frontend-/Backend-Regressionen, wegwerfbare PostgreSQL-Integration und Browser-Bedienung sind im begleitenden Prüfbericht dokumentiert. Browserbilder verwenden das echte gebündelte React-UI mit einem synthetischen Testkonto und Test-APIs; sie sind keine Aufnahme des BoCo-Produktivsystems. Historische DEV46- und frühere Prüfdateien bleiben historische Nachweise.
