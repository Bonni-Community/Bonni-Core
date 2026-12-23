# Vollständiger Umbau der aktiven Bonni-Core-x-Linie

Verbindliche Grundlage ist `bauplan/Bonni-Core-x-Bauplan-20261223.md`.
Dieses Register dokumentiert den begonnenen Umbau, keine Fertigmeldung.

## Unveränderliche Frontend-Grundlage

Layout, Menüs, Navigation, Desktop, Fenster und Bedienabläufe bleiben erhalten.
Bestehende x-URLs, Datenformen, Fehlercodes und Berechtigungen bleiben gültig,
bis ein ausdrücklich kompatibler Ersatz nachgewiesen ist. Eingaben, Warenkorb
und Mitgliederauswahl bleiben auch während Hintergrundaktualisierungen erhalten.
Für diesen Schritt wurde keine Datei unter `apps/frontend` verändert.

## Ausgangslage und nachvollziehbare Erfassung

`native-migration-inventory.json` erfasst die aktive x-Quelle mit TypeScript-AST.
Die historische Referenz `migration/typescript` wird nicht mitgezählt und bleibt
unverändert. Vor der ersten weiteren Übernahme: 498 aktive TS-Dateien,
380 statisch erkennbare Routendeklarationen in 64 Dateien und 9 native
Controller-/Methodendeklarationen. Controllerdeklarationen sind keine Endpoint-
Zahlen und beweisen für sich keine fachliche Migration.

Die Erfassung expandiert keine Router-Mounts, dynamischen Pfade oder Aliase.
Das Laufzeitinventar und Verbraucher-/Rechtevergleiche müssen daher jede einzelne
Übernahme ergänzen. Das Inventar ist mit `node tools/inventory-native-migration.ts`
prüfbar und mit `--write` nach Änderungen aktualisierbar. Der frühere historische
346-Routen-Wert wird nicht als aktueller Migrationsfortschritt verwendet.

## Umstellung je Bereich

| Bereich | Verantwortung | Status | Verbraucher / Pflichtnachweis | Nächster Schritt |
| --- | --- | --- | --- | --- |
| Core-Metadaten, Capabilities, Socket-Tickets | Core | Native Umsetzung vorhanden | SDK, bestehende HTTP-/Rechte-/Origin-Tests | Gemeinsam vorgeschaltete Adapter-Middleware später in native Guards/Interceptor überführen |
| `/api/health`, `/api/health/live` | Core Runtime | Native Umsetzung / in Abnahme | Plattform, lokales Backend, Notlauf, Container-/Proxy-Checks | Vergleich aller drei Listener und Antwortvalidierung; alte Handler sind entfernt |
| Readiness, lokales Update-Gate, Candidate-Probe | Core Runtime | Adapter | Deployment, Update-Runner, striktes DB-/Modul-Gate | Vollständigen Zod-Vertrag einschließlich Fallback und Module erfassen, dann nativ übernehmen |
| Anmeldung, Sitzungen, MFA und Wiederherstellung | Core Identity | Adapter | Alle Frontends; Widerruf, Limits, Recovery- und MFA-Tests | Verträge und konkrete Verbraucher je Route aufnehmen; bestehende Prüfungen vor Umschaltung beibehalten |
| Benutzer, Rechte, Kontakte und Profile | Core Identity / Organization | Adapter | Core-Frontend und App-Fähigkeiten | Feld- und Aktionsrechte erfassen, Services injizierbar machen |
| Dateien, Verbindungen und persönliche Ablage | Core Storage | Adapter | Explorer, Uploads, private Dokumente | Upload-Verträge, Scope-/Lösch-/Dateiprüfungen migrieren; Bereinigung separat abnehmen |
| Apps, Add-ons, Installation und Lebenszyklus | Core Platform | Adapter | Programme, Store, laufende App-Frames | Vertrauensklassen und Prozessgrenzen umsetzen, Lifecycle- und Rechtegleichheit nachweisen |
| Updates, Backup, Betrieb und Diagnose | Core Operations | Adapter | Control Plane / Agent, Administration | Zustands- und Aktionsverträge erfassen, wiederherstellbare Betriebsabläufe erhalten |
| Dauerhafte Echtzeitrevisionen und gemeinsamer Outbox-Transport | Core + jeweilige App | Offen | Stüberl / Kontor, Ausfall- und Replay-Tests | Transaktionen und Datenrechte nachweisen, bevor bestehende Finanz-Outboxes ersetzt werden |
| Caddy, Agent, Control Plane und isolierte Worker | Core Operations | Teilweise vorhanden / Ziel offen | Laufender App-Betrieb ohne ständig erreichbare Zentrale | Deployment und Ausfallverhalten gemäß Bauplan abnehmen |

Die weiteren konkreten Routendateien stehen vollständig in der statischen
Erfassung, soweit sie der dort beschriebenen Erkennung entsprechen. Eine Zeile
hier ersetzt nicht den individuellen Routen-/Verbraucher-/Rechtevergleich.

## Erster weiterer Implementierungsschritt

Die beiden Liveness-URLs besitzen ein eigenes natives Nest-Modul, einen
injizierten Service und ein gemeinsames Zod-Antwortschema. OpenAPI und SDK
übernehmen denselben Vertrag. Es gibt keine Weiterleitung an einen alten
Request-/Response-Handler. Die zugrunde liegende Runtime-Funktion bleibt die
bestehende Quelle des fachlichen Zustands.

Die bisherige gemeinsame Schutzkette wird für jeden Listener getrennt vor den
nativen Controllern erfasst: Plattform mit Auth-/Probe-Schutz, lokales Backend
mit lokalem Datenbankkontext und Notlauf zusätzlich mit Schreibsperre. Dadurch
verliert die Umstellung des gemeinsam benutzten Health-Routers keine lokalen
oder Notlauf-Endpunkte. Readiness und Update-Probe verbleiben ausdrücklich im
Register, bis ihre eigene Migration geprüft ist.

Pflichtprüfungen: Aliasgleichheit, Antwortvalidierung, serverseitige Request-Id,
Origin-Schutz, die bisherige Groß-/Kleinschreibungs- und Slash-Toleranz sowie alle drei echten Listener in der HTTP-/Datenbankintegration.
Daneben bleiben die vollständigen Core- und Frontendtests erforderlich. Keine
Schemaänderung, Signierung, Installation oder Produktionsumschaltung in diesem
Schritt. Der vollständige Architekturumbau bleibt bis zur gesamten Abnahmematrix
des Bauplans offen.
