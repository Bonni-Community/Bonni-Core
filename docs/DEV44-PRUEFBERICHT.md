# Bonni Core DEV44 – Offline-Manipulationsschutz

Stand: 17.12.2026. Fertig gebaut und getestet; signierfertig, noch nicht mit dem Produktionsschlüssel freigegeben. Keine Installation oder Änderung auf BoCo.

Der Core prüft beim Start eine mit Ed25519 signierte Referenzliste. Dateigröße und SHA-256 erkennen auch Änderungen mit unveränderter Dateigröße. Fehlende, zusätzliche oder umgeleitete Programmdateien führen zum Abbruch. Neue Hashwerte allein sind keine Freigabe. Der öffentliche Release-Schlüssel bonni-release-set-01 ist fest eingebunden; ein eigener Schlüssel oder ein DEV-Schalter ersetzt ihn nicht.

Geschützt sind Core-Quellen und Builds, bereitgestelltes Frontend, Core-Skripte, Ops-/Prisma-Bestand, installierte Abhängigkeiten einschließlich des generierten Prisma-Clients sowie feste Paket- und Compiler-/Prisma-/Vite-Konfigurationen. Die regulären, redundanten, direkten und älteren Wrapper-Starteinstiege prüfen vor Anwendungs- und Datenbankcode. Externe Frontend- und Prisma-Engine-Umleitungen werden abgewiesen.

Datenbanken, Logs, .env, Brandingdaten und separat installierte Apps bleiben eigenständige Bereiche. Apps behalten ihre bisherigen Freigaberegeln und laufen weiterhin im Core-Prozess. Dieser Auftrag fügt keinen Laborweg oder allgemeinen DEV-Freischalter hinzu.

## Lieferumfang

- Bonni-Core-0.1.22-x-DEV44-Signierpaket-Linux-x64-Node24.zip: vollständiger Linux-x64-Build mit Abhängigkeiten und vorbereiteter CORE-INTEGRITY.pending.json. Glibc/OpenSSL 3, Node 24 extern erforderlich. Keine Produktionssignatur und keine erzeugten privaten Testschlüssel.
- Bonni-Core-0.1.22-x-DEV44.zip: Quell- und Buildstand ohne node_modules und ohne vorbereitete Runtime-Referenz. Vor eigenem Signieren npm ci, npm run build und npm run integrity:prepare ausführen.

Die vorbereitete Runtime umfasst 24.250 Einträge und 652.769.500 geschützte Dateibytes. Das Archiv erhält Symlinks und Dateimodi; unter Linux mit unzip entpacken. Beim fertigen Signierpaket vor dem Signieren weder npm ci noch einen erneuten Build ausführen.

## Selbst signieren

Im entpackten Projektstamm den vorhandenen externen Bonni-Keystore verwenden; den Beispielpfad anpassen:

```bash
npm run integrity:sign -- --keystore /DEIN/EXTERNER/PFAD/bonni.private.json --password-stdin --key-id bonni-release-set-01
npm run integrity:verify
```

Das Passwort wird im Terminal verdeckt eingelesen. Keystore/Schlüssel außerhalb des Core-Verzeichnisses aufbewahren; reguläre Datei mit höchstens 0600. Alternativ unterstützt der Signierer --private-key mit der bestehenden Ed25519-Release-Schlüsseldatei. Er generiert oder registriert keinen Ersatzschlüssel. Signieren erfordert POSIX-Dateiberechtigungen; unter Windows wird dieser Weg abgewiesen.

Nach erfolgreicher Freigabe und vorhandener lokaler Laufzeit-/Datenbankkonfiguration: npm start. Ohne gültige CORE-INTEGRITY.json bleibt der reguläre Start gesperrt. Spätere Änderungen an Quellen, Build, Dependencies oder Prisma-Client verlangen eine neue autorisierte Referenz. Die ausführliche Anleitung liegt im Paket unter docs/DEV44-OFFLINE-INTEGRITY.md.

## Prüfung

| Prüfung | Ergebnis |
| --- | --- |
| Vollständiger Build einschließlich Prisma, Frontend-Staging und Hardlink-Aufbereitung | bestanden |
| Strikte Workspace-, Tests- und Tools-Typprüfung | bestanden |
| Unit-Tests einschließlich 38 Integritäts-, 10 CLI- und 6 Build-Aufbereitungsprüfungen | 103 bestanden |
| Datenbank-Mirror-Journal | 14 bestanden |
| Frontend | 56 bestanden |
| Backend-Regressionsprüfungen mit wegwerfbarer PostgreSQL-Datenbank | 69 bestanden |
| Vollständiger HTTP-Start, Login, Rechte, Integrationen und Mirror-Vorbereitung | bestanden |
| Signierter Teststart; gleiche Dateigröße manipuliert; Test-/Skip-ENV; nur Pending ohne Signatur | erwartete Freigabe bzw. Sperre |
| Native Node-Ausführung des Signierwerkzeugs und tatsächliches integrity:prepare | bestanden |
| Inventar und Typaudit | bestanden |
| Archiv-Herkunftsreferenz: 1.727 Dateien, Größe und SHA-256 | unverändert |
| Git-Abstammung, main-Abgleich und Git-Tracking-Teil der Portprüfung | nicht prüfbar: Quell-ZIP enthält kein Git-Repository |

Die Funktionsprüfungen verwendeten getrennte temporäre Runtimekopien mit kurzlebigen Testschlüsseln. Der Produktionsschlüssel wurde weder benötigt noch erzeugt. Die echten Programmeinstiege wurden mit unverändertem Prüfverfahren getestet; es gibt dafür keinen Produktions-ENV-Bypass. Die Native-Node- und Build-Aufbereitungsregressionen wurden nach den letzten Werkzeugkorrekturen erneut ausgeführt.

## Grenzen

Der Schutz erkennt Abweichungen beim ursprünglichen geprüften Startweg. Wer Prüfer, Startprogramm, Node, Betriebssystem oder den laufenden Prozess kontrolliert und ersetzt, kann eine rein lokale Softwareprüfung ebenfalls verändern. Permanente Arbeitsspeicherprüfung, Prozessisolation und ein unabhängig geschützter Schutz gegen Rückkehr zu älteren gültig signierten Ständen sind damit nicht geschaffen. Bestehende Update-/App-Freigaben und Datenintegrität sind separate Regeln. Vollständige Unveränderbarkeit auf einem vom Angreifer kontrollierten Rechner wird nicht zugesichert.

Die Umsetzung betrifft die aktive Core-x-Linie. migration/typescript wurde unverändert erhalten; ein Abgleich mit einem aktiven main-Repository wird nicht behauptet.
