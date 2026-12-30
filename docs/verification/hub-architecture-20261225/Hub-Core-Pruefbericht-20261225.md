# Hub und Bonni Core – Prüfbericht vom 25. Dezember 2026

Die lokale Anpassung von Hub an die vorhandene Core-Architektur ist abgeschlossen. Bonni Core wurde als Grundlage geprüft und gezielt für die gemeinsame Vertragsnutzung und einen Fehlerfall beim Aufräumen ergänzt. Dieser Stand ist ein privater Quell- und Prüfstand; kein zertifiziertes Installationspaket.

## Architektur und Änderungen

Bonni Core besitzt bereits den NestJS-/Fastify-Host in `packages/http`, native Nest-Module und seine bestehende Modulladeverwaltung. Hub lief bereits mit einem Nest-ApplicationContext. Diese Struktur bleibt erhalten. Hub und Core werden als getrennte Gitprojekte geliefert; ihre genauen Commits und Trees stehen in den jeweiligen CHECKPOINT-Dateien.

| Baustein | Ergebnis |
| --- | --- |
| Gemeinsame Verträge | `@bonni/hub-contracts` 0.1.0 als eigenständiges versioniertes Paket; Zod als Datenvertragsquelle, daraus öffentliche Typen und OpenAPI-Komponenten |
| SDK | `@bonni/sdk` 0.1.23 exportiert die Hub-Verträge und einen Client für bereits gewährte Core-Ports; lesende und ältere Teilmengen bleiben erhalten |
| Produkte, Struktur, Inventar | Vertragsnamen `hub.products/v2`, `hub.tree/v1`, `hub.inventory/v1`; 16, 2 und 7 Provideroperationen |
| OpenAPI | 50 Komponenten und `x-bonni-module-ports`; Hub öffnet keinen HTTP-Listener und erhält keine neuen HTTP-Routen |
| Hub-Lifecycle | Zulassung vor dem ersten Warten schließen, Initialisierung und laufende Aufrufe verfolgen, vollständig abwarten, dann Nest schließen |
| Core-Lifecycle | Unbestätigte Registrierungsbereinigung eines authentifizierten First-Party-Moduls sperrt weitere Starts dieses Moduls bis zum Prozessneustart; externe Pakete können die First-Party-Sperre nicht durch einen kopierten Fehlercode auslösen |
| Datenzugriff | Nur die bisherigen sechs Hub-Delegates; Verbindungen, Rechte, Identität und Core-Logger bleiben beim Host |
| Bestehende Fachregeln | Mengen als genaue Dezimalwerte, Reservierungen, Revisionen, wiederholbare Buchungen, verlorene Bestätigungsantworten und Wiederaufnahme bleiben erhalten |

Hub bleibt unabhängig von der Installation einzelner Fach-Apps. Seine Bedienung erfolgt durch die Fach-Apps. Es verwendet als autorisiertes First-Party-Add-on den Core-Prozess; dies ist keine zusätzliche Betriebssystem-Sandbox für Hub. Die bestehende Isolation fremder Add-ons bleibt Aufgabe des Core.

Erforderlich ist genau der geprüfte Core-0.1.23-Stand dieses Kits einschließlich des SDK-Exports `MODULE_REGISTRATION_CLEANUP_FAILURE`. Eine ältere Installation mit derselben Versionsnummer ist nicht pauschal kompatibel. Hub importiert diesen Export vor dem Erzeugen seines Nest-Kontexts. Die Versionsangabe allein ersetzt den neuen Featurevertrag nicht. Node.js ab 24 ist erforderlich; geprüft wurde mit Node 24.24.0.

## Abgeschlossene Prüfungen

| Prüfung | Ergebnis |
| --- | --- |
| Core und Hub – vollständiger Build und strenge Typprüfung | Bestanden |
| Hub-Tests | 96 bestanden, keine Fehler oder Skips |
| Core-Unitprüfungen | 808 bestanden, 1 bestehender AF_UNIX-Skip, 0 Fehler; 809 Fälle insgesamt |
| Core-Frontend / Mirrorjournal | 337 / 15 bestanden |
| Core-Backendregressionen | 72 bestanden |
| Core-Gesamtintegration | 284 HTTP-/Browserschritte, 65 Rechtechecks, 14 Notlaufprüfungen und 44 Add-on-Isolationsprüfungen bestanden |
| Bestehende Tabellen im Mirror-Aufbau | 92 geprüft; Daten erhalten, kein Schemareset |
| Geschützter kompilierter Runtime-Probe | 17 Checks bestanden; ungültiges Profil und ungültige Argumente abgewiesen, ungültige Envdatei nicht eingelesen |
| Signierter Teststart | In jeder der drei Core-Testphasen 6 Start-/Manipulationsprüfungen bestanden; temporäre Testidentität, keine Produktionsschlüssel |
| Hub/Core/PostgreSQL | Unveränderter bisheriger Integrationstest und 9 zusätzliche Szenarien bestanden; bestätigte Bereinigung |
| Gemeinsame Verträge und SDK | 15 Hub-Vertragstests und 3 Core-SDK-Tests bestanden; bereits in den jeweiligen Gesamttests enthalten |
| Projektabhängigkeiten | Sauberes Offline-npm-ci für Hub und separat für Core bestanden; lokale Archive und Auflösung geprüft |
| Aktuelle Core-Portzuordnung, Inventar und Typaudit | Exit 0; keine Typdiagnosen |

Der PostgreSQL-Test verwendet die tatsächlichen Core-Register, die begrenzte Core-Datenbankverwaltung und das gebaute Hub-Nest-Modul. Die unveränderten Anschlussquellen von StüberlApp, HocketApp und WorksApp stammen aus dem bereitgestellten App-Quellarchiv vom 21. Dezember; ihre Bytes sind mit SHA256 belegt. Geprüft wurden unter anderem Stüberl-Bereitschaft und Restore, Hocket-Paginierung und exakte Mengen, Works-Geräteidentität und Struktur, Reservierungen, Rechte, Neustart, Antwortverlust und wiederholbare Wiederaufnahme. Eine beim Deaktivieren bereits schreibende echte PostgreSQL-Transaktion wird ohne Commit oder Veröffentlichung zurückgerollt und vollständig abgewartet.

Die 20 an die erfolgreiche Hub-Integration gebundenen Dateien und Paketarchive wurden nach dem sauberen Hub-Neubau erneut gegen ihre Prüfsummen geprüft. Hub und Core enthalten dasselbe Hub-Vertragsarchiv. SDK und Core-Verträge sind mit ihren tatsächlichen lokalen Archiv-Hashes gebunden. Die npm-Umgebung meldet bestehende `allowScripts`-Warnungen zu zehn Installskripten; diese Policy wurde nicht geändert. Die Offline-Prüfung bestätigt Abhängigkeitsinstallation und Vertragsauflösung, keine Freigabe sämtlicher optionaler nativer Installskripte.

## Dateierhalt und genaue Grenzen

Zur Core-Basis `c83362d2156aa169f3baed7df6bd5a67e8fe3dee` bleiben 418 Frontenddateien, 31 Prisma-Dateien, 37 benannte aktive Schemadateien, 17 SQL-Migrationen und 1.727 Legacy-Referenzdateien byte- und modusgleich; die Gruppen überlappen teilweise. Im Hub sind alle 38 Dateien aus Modellen, SQL, Datenbankkit und Metadaten bytegleich zur Basis `93b5a2f6f5e1ce896d1e030036f5a96e7842ff8c`. Dieser Nachweis betrifft Quelldateien, keinen laufenden Datenbankbestand. Die Lockdateien wurden für die neuen gemeinsamen Projektpakete bewusst geändert.

Der bestehende Core-Mischbestand bleibt `fullyTyped=false`: 563 explizite `any` gegenüber vorher 564 sowie bestehende JavaScript-Dateien. Die aktuelle Typprüfung ist grün; eine vollständige native Neuportierung des gesamten Core wird dadurch nicht behauptet.

Die historischen Gitgates bleiben unverändert blockiert: `verify:baseline` fehlt Commit `4e6b5fc33834d8944d944cd0505bd5d03583040f`, `sync:check` fehlt Commit `bb2affd65fa8d95c5e6c928b9ce1f8c11c4005af`. Beide wurden aktuell einmal ausgeführt, beide enden mit Exit 1. Der lokale main-Zweig ist vorhanden; historische Metadaten wurden nicht vorgeschoben oder gelockert.

Ein bestehender privater Callback-Test benötigt einen AF_UNIX-Listener, dessen Bind diese Ausführungsumgebung verweigert; dieser eine Skip bleibt offen. Der Hub-Verbindungstest startet keine vollständigen Fach-Apps, keinen Fach-App-Browser und keinen zertifizierten Hub-Installer. Reale Docker-/AppArmor-, Windows- und Zielserverabnahmen sind weiterhin gesondert erforderlich. Die aktuelle Core-Browserintegration ist davon getrennt und bestanden.

Es gab keine Produktivinstallation, keine Änderung produktiver Datenbanken, keine Produktionssignatur, keinen Push und keine Veröffentlichung. Vor einer Veröffentlichung wird der konkrete Paketstand gesondert besprochen und freigegeben.

## Wiederherstellung und erneute Prüfung

Beide ZIP-Dateien enthalten je einen vollständigen Gitbundle, SHA256-Dateiliste, CHECKPOINT und Wiederherstellungsanleitung. Die Bundles wurden unabhängig geklont, mit `git fsck` geprüft und auf identische Commits und Trees kontrolliert. Frühere Archive oder GitHub-Zugang werden zur Wiederherstellung nicht benötigt. Die Projekte nebeneinander als `bonni-core` und `hub` wiederherstellen und Node.js ab 24 verwenden.

Im Core:

```bash
npm ci
npm run build
npm run typecheck:workspaces
npm test
npm run test:integration
node tools/test-with-integrity.ts addon-probe
```

Im Hub:

```bash
npm ci
npm test
npm run typecheck
node --import tsx scripts/generate-contracts.ts --check
CORE_ROOT=../bonni-core npm run test:core
```

NPM-Abhängigkeiten benötigen den Cache oder Paketserver; die privaten Projektarchive sind vollständig in den jeweiligen Repositories mitgeführt. Die Core-OS-/Browserprüfungen benötigen die in der bestehenden Core-Dokumentation genannten Linux-Sandboxwerkzeuge und Chromium. Aktuelle Einzelbelege liegen in Core unter `docs/verification/hub-architecture-20261225` und in Hub unter `verification/architecture-20261225`. Ältere Prüfverzeichnisse behalten ihren historischen Stand.
