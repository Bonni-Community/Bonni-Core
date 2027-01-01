# Bonni Core – Umbau der Backend-Architektur

Verbindliche Grundlage ist `bauplan/Bonni-Core-x-Bauplan-20261223.md`.
Dieses Register dokumentiert den begonnenen Umbau, keine Fertigmeldung.
Aktueller lokaler Abnahmestand: 25. Dezember 2026. Die weiter unten erhaltenen
älteren Gesamtzahlen gehören jeweils zu ihrem damaligen Checkpoint.

## Unveränderliche Frontend-Grundlage

Layout, Menüs, Navigation, Desktop, Fenster und Bedienabläufe bleiben erhalten.
Bestehende URLs, Datenformen, Fehlercodes und Berechtigungen bleiben gültig,
bis ein ausdrücklich kompatibler Ersatz nachgewiesen ist. Eingaben, Warenkorb
und Mitgliederauswahl bleiben auch während Hintergrundaktualisierungen erhalten.
Die frühere Runtime-/Finanzrunde änderte keine Frontenddateien. Open-Tabs-V2
ändert technische Hooks; JSX-Markup, Styles und Assets bleiben bytegleich.
Nachweis: `verification/abschlussrunde-20261224/frontend-preservation.json`.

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
| `/api/health`, `/api/health/live` | Core Runtime | Native Umsetzung / lokal geprüft | Plattform, lokales Backend, Notlauf, Container-/Proxy-Checks | Vergleich aller drei Listener und Antwortvalidierung; alte Handler sind entfernt |
| Readiness, lokales Update-Gate, Candidate-Probe | Core Runtime | Native Umsetzung / lokal geprüft | Deployment, Update-Runner, vollständige Zod-Verträge für DB-/Fallback-/Modulzustand, SDK 200/503 | Gemeinsame Listener-/Candidate-Integration und unveränderte Schutzketten nachweisen; alte Handler entfernt |
| Kontor-Prozessor und Dokumentzugang zu Capture | Core Module Services | Implementiert und lokal geprüft | Tatsächliche Konsumdeklaration, frische Core-Autorität, Neustart, Grant-Widerruf und kanonischer Beleg-Commit | Linux-Betriebsabnahme von Container, Unix-Socket und Agent getrennt durchführen |
| Stoppen von Publikationen, Zustellungen und PDF-Arbeit | Core Lifecycle | Drain-Grenze ergänzt | Bereits begonnene Arbeit einschließlich abschließendem DB-Commit und nachträglich gestarteter Zustellung abwarten | Gezielt blockierte SQL-/Cleanup-Vorgänge sowie gesamte Modulregression prüfen |
| Runtime-Status einschließlich öffentlicher Aliase | Core Runtime | Nativ und lokal geprüft | Sechs URLs, Zod/OpenAPI/SDK und alle drei echten Listener | Zusätzliche Betriebsabnahme des Zielverbunds |
| Client-Log und Operations-Diagnose | Core Diagnostics | Nativ und lokal geprüft | Alte Rechte, Bodygrenzen, Fehlerreihenfolge, Rate-Limits, SDK-POSTs | Andere Systemdiagnose-Routen bleiben separat zu migrieren |
| Branding-Datenbankspiegelung | Core Branding | Konkreter Fehler korrigiert | Autoritatives Journal, gleiche Audit-IDs, kein unabhängiger Reserveschreiber | Branding-Fachdomäne bleibt noch Adapter; bestehende Divergenzen nicht überschreiben |
| Capture-Dokumentbereinigung | Capture Storage | Lokal geprüft | Vollständige Generationen, zwei Negativnachweise je Objekt, 26 Regressionen | Allgemeine Core-/App-Ablagebereinigung und Lastabnahme bleiben offen |
| Anmeldung, Sitzungen, MFA und Wiederherstellung | Core Identity | Adapter; begrenzte Notlauf-Adminanmeldung lokal abgenommen | 13 echte Notlaufchecks einschließlich Browserlogin/Control Center; dedizierter Authwriter, lesende Basis, getrennte JWT-Signatur; ACL16/16 | Übrige native Authmigration und Zielsystemabnahme; keine Offline-Anmeldung oder allgemeine Restorefreigabe |
| Kontakte | Core Organization | Zwölf echte native Service-Routen | Gemeinsame Zod-DTOs, SDK/OpenAPI; 9 Kontakt-/SDK-Fälle, gleiche Domänenservice-Instanz wie Modulport | TCP-Gesamtabnahme: 25 neue Kontaktabnahmen bestanden |
| Personenidentitäten und Ausweiscodes | Core Identity / Organization | Acht native Service-Operationen mit bisherigen Listener-Aliasen | 42 gezielte Native-/HTTP-/Domänenfälle und 7 SDK-Fälle; gemeinsame Zod-Verträge, OpenAPI einschließlich Idempotency-Key; echte Alias-/Authabnahme im gemeinsamen 131-Schritte-Lauf | Übrige Benutzer-/Profil-/Rechtedomänen bleiben Adapter |
| Benutzer, Rechte und Profile | Core Identity / Organization | Adapter | Core-Frontend und App-Fähigkeiten | Individuell nativ migrieren; Rechte beibehalten |
| Dateien, Verbindungen und persönliche Ablage | Core Storage | Adapter | Explorer, Uploads, private Dokumente | Upload-Verträge, Scope-/Lösch-/Dateiprüfungen migrieren; Bereinigung separat abnehmen |
| Apps, Add-ons, Installation und Lebenszyklus | Core Platform | Adapter; Entry-Containment vor Vorbereitung/Import ergänzt | 10 neue Pfad-/Dateisystem-/Loader-Gegenproben und 3 bestehende Loader-/Cleanup-Fälle | Verifizierte Installations-/Staging-Herkunft und echte externe OS-Isolation bleiben offen |
| Native First-Party-Fachmodule | Core Loader / HTTP | Optionaler Startup-Port implementiert und lokal geprüft; unveröffentlicht, 29.12.2026 | Echte Nest-DI-/Zod-/Actor-/Ingress-/Revoke-/Drain-Prüfungen; bestehende Native-/Loaderregression getrennt dokumentiert | Konkrete App-Fachdomäne separat anbinden und abnehmen; neue Routes nach Hostinitialisierung nur nach Neustart; keine zweite Fachimplementierung im Dispatcher |
| Updates, Backup, Betrieb und Diagnose | Core Operations | Adapter; begrenzte Notlauf-Verwaltung lokal geprüft | Lesende Statuspfade, Diagnose, DB-Ping, Sicherungsvalidierung und gefenceter Local-Source-Programmrollback; gemeinsamer Notlauf-/HTTP-/PG-Lauf bestanden | Datenbankrestore, Docker-Programmrollback und vollständige Zielsystemabnahme bleiben gesperrt |
| Dauerhafte Open-Tabs-Revisionen | Core + Stüberl | V2 und externer Hostabschluss implementiert; lokale Abnahme | Atomarer Fachcommit/Revision/Outbox; Snapshot/Delta; persistente Freigabe mit Datenbank-, Programm- und Routingbindung; Neustart-/Widerrufsschutz | Reguläre Signierung und Zielinstallation offen; ausdrücklicher Wartungsaufruf: `STUEBERL-REALTIME-BETRIEB.md` |
| Gemeinsamer PDF-Outbox-Transport | Core + Capture | Implementiert und lokal geprüft | Gleiche versionierte Engine, 11 SQL-/Redis-Abnahmefälle, 12 Queue- und 7 Verbundregressionen | Linux-Betriebsabnahme getrennt durchführen; neue Finanz-Core-Anbindung separat abnehmen |
| Gemeinsamer Finanztransport im Core | Core Domain Messages | Implementiert, begrenzter lokaler Upgradeplan geprüft | Wrapper11/11 mit Hospitality3+Rahmen; Migration12/12; Upgrade27/27 mit echter Altledger-/Capture-/Teilcommit-Abnahme | Linux-/Mehrprozessabnahme und historische fremde Bridge-Datenkonvertierung offen; keine CONNECT-Fence und keine allgemeine READY-Freigabe |
| App-lokale Finanz-Outboxes und Empfänger | Jeweilige App | Bestehende Verträge erhalten | Eigene Fachtransaktionen, Outboxes, Inboxes und HTTP-/Publish-/Subscribe-Aufrufe | Hocket-Bewirtungsempfänger ist portiert und echt PG-geprüft; weitere Kombinationen/Fachketten separat abnehmen |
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
oder Notlauf-Endpunkte. Auch Readiness und Update-Probe besitzen nun native
Controller/Services; die Plattform-Probe-Sperre bleibt vorgeschaltet.

Pflichtprüfungen: Aliasgleichheit, Antwortvalidierung, serverseitige Request-Id,
Origin-Schutz, die bisherige Groß-/Kleinschreibungs- und Slash-Toleranz sowie alle drei echten Listener in der HTTP-/Datenbankintegration.
Daneben bleiben die vollständigen Core- und Frontendtests erforderlich. Keine
Schemaänderung, Produktivsignierung, Installation oder Produktionsumschaltung in diesem
Schritt. Der vollständige Architekturumbau bleibt bis zur gesamten Abnahmematrix
des Bauplans offen.

## Fortsetzung vom 24. Dezember 2026

Wiederherstellbare Grundlage sind `x` bei `a08607c`, der gesicherte Capture-Patch
zum früheren lokalen Checkpoint `5b00443` und der vorhandene Implementierungszweig
bei `f090e2f2`. Beide Arbeitswege wurden lokal zusammengeführt; der gemeinsame
Ausgangscheckpoint lautet `67fccd5`. Der spätere im Chat berichtete Stand vom
24.12. wurde weder in GitHub noch in den verfügbaren Archiven wiedergefunden.

Der historische Snapshot vor Kontakte/V2 führte 507 aktive TS-Dateien,
367 Adapterdeklarationen/60 Dateien und 27 native Deklarationen. Der abgeschlossene
Kontakte-/V2-Stand führte 510 aktive Quellen, 355 Adapterdeklarationen/59 Dateien und 44
native Deklarationen einschließlich Controller-Dekoratoren.
Diese Werte sind weiterhin keine Zahl vollständig portierter Fachendpunkte.
Der damalige Typaudit zählte 574 explizite `any`-Stellen, vollständige TS-Quellabdeckung
und weiterhin `fullyTyped: false`; alle konfigurierten TS-Diagnosen sind null.

Die damalige Runtime-/Finanzfortsetzung erhielt das Frontend des Ausgangsstands
dateigenau; die aktuelle V2-Fortsetzung ändert ausschließlich technische Hooks. `Request-Id` und der bisherige `X-Request-Id`-Alias führen dieselbe
serverseitige Kennung; eingehende Client-Kennungen ersetzen sie nicht.

Der optionale `backgroundPdfJobs.invokeDocuments`-Port ist ausschließlich bei
passender Capture-Konsumdeklaration verfügbar. Er nutzt den tatsächlichen
staged Moduldienst und die unveränderten gemeinsamen Capture-Schemas. Er
erteilt keine eigene Autorität und ergänzt keine Parser-Mounts im Core.
Der alte `run`-/`enabled`-Vertrag bleibt erhalten. Der aktuelle gesicherte
Kontor-Stand benötigt bei aktivierter Redis-Queue zusätzlich
`registerProcessor`, `runRegistered` und `resume`. Diese Fähigkeiten sind seit
dem gesicherten Queue-Checkpoint `a9cd85f` implementiert und mit dem tatsächlichen
Kontor-/Capture-Ablauf lokal geprüft. Eine Betriebsfreigabe für Container,
Unix-Socket und Agent auf Linux wird dadurch weiterhin nicht behauptet.

Zod ist für Backend, gemeinsame Verträge, Nest-Integration und Capture auf
dieselbe vorhandene Version 4.4.3 gebunden. Damit werden die beim Zusammenführen
aufgetretenen unterschiedlichen Laufzeit-/Deklarationstypen vermieden. Andere
Abhängigkeitsversionen bleiben erhalten.

Neue Prüfprotokolle und der wiederherstellbare Quellcheckpoint werden getrennt
von früheren Prüfergebnissen gesichert. Die bekannten historischen Git- und
Versionsprüfer bleiben offen, solange ihre tatsächlichen Voraussetzungen nicht
erfüllt sind; die Erwartungen werden für diese Fortsetzung nicht abgesenkt.


## Weitere Fertigstellung vom 24. Dezember 2026

Die vier Runtime-Status-URLs und ihre zwei bisherigen öffentlichen Aliase
besitzen native Nest-Controller/Services, Zod-Antwortprüfung sowie additive
OpenAPI-/SDK-Operationen. Die ursprünglichen Runtime-Funktionen bleiben die
Zustandsquelle; der alte Runtime-Router und beide Alias-Handler sind entfernt.
Client-Log und Operations-Diagnose sind ebenfalls nativ übernommen. Ihre alten
Handler sind entfernt, die bisherigen Body-, Auth-, Rechte-, Fehler- und
Rate-Limit-Verträge sind durch Vergleichstests abgedeckt. Details stehen in
`architecture/native-runtime-status.md` und `architecture/native-client-diagnostics.md`.

Die gemeinsame native Eingangskette gibt ausschließlich den bereits begrenzt
eingelesenen Body an Nest weiter; JSON-Inhalte setzen keinen Authmarker.
Die SDK-Erweiterung erhält bestehende GETs und das bodylose Socket-Ticket.

Der Core-Hop der Finanzzustellung verwendet nun dieselbe versionierte
`@bonni/outbox`-Engine wie PDF/Capture. DomainMessage und `FINANCE_SYNC`-Event
werden atomar gespeichert; tokengebundene Abschlüsse und private Attempt-IDs
erhalten die bisherigen öffentlichen Zustellnachweise. Die App-lokalen
Fach-Outboxes, Inboxes, Poller und HTTP-Verträge bleiben erhalten. Achtzehn
Finanzprotokolle sind dauerhaft; nur die beiden History-Protokolle behalten
TTL und fünf tatsächliche Verarbeitungsversuche. Request-, Event- und
Versuchskorrelation sowie SQL-Expand, begrenzter Backfill und Spiegel-Replay
sind in `architecture/finance-outbox.md` beschrieben.

Der ursprüngliche Finance-Transportnachweis besteht mit 7/7 Tests (sechs Unterfälle plus
Rahmenfall), die SQL-Migrationsabnahme mit 12/12 ohne Skips einschließlich UTC,
Berlin, New York und echtem Re-Prisma-Push mit anschließendem Ledger-Skip. Separate Core-/Kontor-Datenbanken und Runtime-Rollen,
`SIGKILL` nach echtem Forderungscommit vor Core-ACK, verspätetes Token-ACK mit
Ergebnis `false`, ACK-Antwortverlust, acht persistierte Versuche und stabile
Ursprungs-/Versuchskennungen sind geprüft. Der Backfillfall umfasst 1.005
Nachrichten; SQL-Monitor-Rechteverweigerung und Recovery sind provoziert.
Der ursprüngliche Forderungsfall belegt eine Forderung mit genau einem Journal, einer
History, einem Subledgerposten, einem Fachaudit und einer Statusoutbox;
Zahlungseingänge bleiben null. Kein fertiger Geld-, PDF- oder Invoice-API-
Gesamtprozess wird daraus abgeleitet. Der aktuelle Kontor-Stand enthält
jetzt den gezielt portierten Hocket-Bewirtungsempfänger mit drei echten PG-Fällen plus Rahmen. Gästezahlungskomponenten bleiben LEGACY_UNRESOLVED/UNCLASSIFIED.

Core-Build und finale Typprüfung bestehen. Core-Units: 517 Fälle, 516 bestanden
und ein Unix-Skip; 15 Mirror- und 337 Frontendfälle bestanden. Die finale
Gesamtintegration besteht mit 70/70 Backendregressionen, 80 HTTP-/Browser-Schritten
(darunter 25 neue Kontaktabnahmen) und 64 Rechte-/Integrationschecks. `verify:port`
besteht für 451 ursprüngliche Quellen und 1.237 Ressourcen. Der frühere Finanz-
Checkpoint mit 55 HTTP-Schritten bleibt unter `verification/finance-transport-20261224`
als eigener Nachweis erhalten. Der abgeschlossene Kontakte-/V2-Stand liegt unter
`verification/abschlussrunde-20261224` und den fachbezogenen Prüfdokumenten;
der neue Weiterbau ab `80aa9f4` ist unten gesondert abgegrenzt.

Kontors vollständiger Backendbuild besteht. Die breite Suite meldet 772 Fälle:
769 bestanden, zwei Skips und einen Fehler bei Unix-`pdf.sock` mit `EPERM`;
keine Scopeänderung und kein neuer Skip. Stüberls finaler Build/Typecheck sowie
Source-/Runtime-/Architektur49/49, Frontendkette50 Schritte/82 Nodefälle und
Desktop31 bestehen. Diese Einschränkungen werden durch gezielte grüne Tests
nicht aufgehoben.

Vor einer späteren Umschaltung müssen alle aktiven alten Core-Empfänger auf
allen betroffenen Prozessen dauerhaft deaktiviert und ihre Dispose-/Drain-
Promises einschließlich ACK erfolgreich abgewartet werden. Erst danach darf
der neue Dispatcher aktiv werden. Gemischter Betrieb alter und neuer
Core-Background-Empfänger ist nicht freigegeben. Diese Dokumentation führt
keine Installation oder Veröffentlichung aus.

Das Spiegeljournal registriert Tabellen und Spaltensignaturen explizit ohne
DDL-Eventtrigger. Vorhandene Installationen nehmen neue Finance-Tabellen daher
nicht automatisch auf. Die Replay-Probe erneuert nach Expand beide Ziele; der
frische Bootstrap erstellt Modelle davor. Der lokale Candidate-Supervisor erneuert jetzt nach persistentem Disable,
vollständigem ACK-Drain und bestätigtem altem Prozessende Capture, SQL und Ledger
in denselben geschützten Transaktionen; Reserve zuerst. Der Plan besteht mit
27 Fällen. Vollständige historische `historyInventory` und signiertes
`applyMigrations`-Delta sind getrennt: alte echte Core-Ledger bleiben erhalten,
unapplied Archivbrücken erhalten keinen Fake-Beleg. Nur `local-single-core`
ist unterstützt; keine CONNECT-Fence, kein allgemeiner READY-Installer und keine
Zero-Downtime-/Mehrprozess- oder Linux-Freigabe. Nachweis:
`verification/FINANCE-UPGRADE-20261224.md`.

Die expliziten Ops-/Domain-/App-Migrationsskripte setzen eine Sekunde
Lockbudget. Ein echter PostgreSQL-Test prüft konkurrierende DDL-/Advisory-Locks,
Rollback ohne Datenverlust und erfolgreiche Wiederholung.

Die vollständige noch offene Architekturarbeit ist in
`architecture/BAUPLAN-ABSCHLUSSSTATUS-20261224.md` aufgeführt. Aktuelle Prüfungen,
Grenzen und dateigenauer Frontendschutz stehen in
`verification/completion-20261224/README.md`. Diese Fortsetzung ist keine
Gesamtfertigmeldung, Veröffentlichung oder Installation.

## Kontakte und Open-Tabs-V2: neue native Bereiche

`system/native/contacts.module.ts` übernimmt alle zwölf Kontakt-URLs mit
nativen Controllern, gemeinsamer Zod-Ein-/Ausgabeprüfung und derselben injizierten
Domänenservice-Instanz wie der Modulport. Vollständiges bisheriges `requireAuth`
bleibt im Ingress; Pfade, 200-/Fehlercodes, Berechtigungsreihenfolge, Query/CSV und
no-store bleiben erhalten. Ungültige Antworten ergeben eine 503-Antwort ohne Privatdaten. SDK
validiert vor Netzwerkzugriff; OpenAPI erhält mehrere Methoden desselben Pfads.
Der alte Kontaktrouter ist entfernt; die unten beschriebene spätere Personenidentitäts-
Vertikale ist ebenfalls nativ, übrige Identitätsdomänen bleiben im Adapter.
Neun gezielte Kontakt-/SDK-Fälle und 25 neue echte TCP-/PG-Abnahmen bestehen.

Nur `stueberl.bar.open-tabs` erhält `bonni.bar-open-tabs/v2`. Fachänderung,
dauerhafte BIGINT-Revision, Historie und Outbox teilen einen Appcommit. Die
gemeinsame Engine transportiert begrenzte Invalidierungsmetadaten. Snapshot und
Cursor stammen aus derselben RepeatableRead-Transaktion; Deltas, 24h-Historie,
1000er-Grenzen und Subscribe/Puffer/Snapshot-Adapter sind geprüft: 9 echte PG-,
15 Core- und 11 App-Fälle im ursprünglichen Prüfstand. Seit dem Weiterbau vom
25. Dezember bindet die echte Appregistrierung das V2-Gate an den externen
Hostabschluss. Dieser bestätigt die tatsächliche Datenbank, Generation, Routing
und das freigegebene Programm. Ohne Beleg bleibt V2 gesperrt; V1 bleibt verfügbar.
Ein Neustart erstellt keinen Beleg. Erstfreigabe und erneute Bindung drehen die
Generation ausschließlich unter bestätigtem Schreibstopp, mit unveränderlicher
Wiederaufnahmeabsicht. Betrieb: `STUEBERL-REALTIME-BETRIEB.md`. Historische Nachweise: `verification/REALTIME-OPEN-TABS-20261224.md`
und `verification/STUEBERL-REALTIME-POSTGRES-20261224.md`.

Generische externe Add-ons benötigen weiterhin verifizierte Installations-/
Staging-Herkunft und Vertrauensentscheidung vor `import(entry)` sowie echte
freigegebene OS-Isolation mit begrenztem IPC/HTTP. Ein bloßer Childprozess genügt
nicht. Loopback-TCP funktioniert hier; Unix-Socket-Bindung und `bwrap`
(`NETLINK_ROUTE`) scheitern mit `EPERM`. Übrige native Fachmigration,
Linux-/Control-Plane-Abnahme und historische fremde Bridge-Datenkonvertierung
bleiben konkrete Aufgaben. Der Hostabschluss für die Stüberl-Echtzeitgeneration
ist inzwischen implementiert; dies erteilt keine allgemeine Betriebsfreigabe.

Alle 1.727 Originalreferenzdateien sind byte-/hashgeprüft unverändert. Historische
`verify:baseline`-/`sync:check`-Prüfer bleiben wegen fehlender Gitobjekte Exit1;
keine Umgehung. Der erste parallele Typaudit endete mit OOM137, der alleinige
finale Lauf bestand mit vollständiger TS-Quellabdeckung und weiterhin
`fullyTyped=false`. Keine Produktions-, Installations- oder Releasefreigabe.

Gemeinsame Ergebnismatrix des abgeschlossenen Kontakte-/V2-Checkpoints:
`verification/abschlussrunde-20261224/result.json`.

## Weiterbau ab Core `80aa9f4`: Identitäten und Notlauf-Verwaltung

Lokale Schlussabnahme vom 25. Dezember 2026. Sie belegt den hier beschriebenen
Code- und Integrationsumfang; offene Bauplan- und Betriebsgrenzen bleiben bestehen.

Die neue Runde übernimmt acht bestehende Personenidentitäts-/Ausweisoperationen
in `system/native/identities.module.ts`. `IdentityManagementSource` injiziert
dieselbe `identityService`-Instanz wie der manifestgebundene Appport. Die alten
HTTP-Handler `platform/security/identities/http.ts` und `routes.ts` sowie ihre
Mounts sind entfernt; die übrigen Benutzerrouten bleiben erhalten.

| Methode | Suffix unter der jeweiligen Identitätsbasis | Erhaltener Vertrag |
| --- | --- | --- |
| GET | leer | Personen suchen/listen, Query `q`/`after`, zusätzliche Queryfelder ignorieren |
| POST | leer | Person ohne Account anlegen; UUID-`Idempotency-Key` erforderlich |
| POST | `/identify` | Bestehenden Code identifizieren; keine neue Authentifizierung |
| GET | `/:identityId` | Personenreferenz lesen |
| GET | `/:identityId/codes` | Öffentliche Ausweis-Metadaten lesen |
| POST | `/:identityId/codes` | Ausweis nach bestehendem Fachvertrag ausstellen |
| POST | `/:identityId/codes/:codeId/display` | Bestehenden Ausweis anzeigen |
| POST | `/:identityId/codes/:codeId/revoke` | Bestehenden Ausweis widerrufen |

| Listener | Erhaltene Basis | Vorgeschaltete Auth-/Rechtegrenze |
| --- | --- | --- |
| Platform | `/api/system/user/identities` | Verifizierte Sitzung, vollständiges `requireAuth`, danach `SYSTEM_ADMIN` oder `auth.users.write` |
| Platform, Local, Emergency | `/api/system/system/user/identities` | Zusätzlich bestehendes äußeres `SYSTEM_ADMIN` vor der Benutzerrouter-Kette |
| Local, Emergency | `/api/system/user/identities`, `/api/system/users/identities` | Bisherige lokale Eingangskette und derselbe Benutzerverwaltungs-Guard |

Der zusätzliche Pluralpfad bleibt auf Platform eine 404; die Migration erzeugt
dort keine neue Oberfläche. Emergency blockiert sämtliche schreibenden
Identitätsoperationen weiterhin vor Auth, Pipes und Service mit 405. Die
administrativen Notlauf-Ausnahmen unten öffnen diese Fachoperationen nicht.
Groß-/Kleinschreibung, Slash-/HEAD-Verhalten, Origin- und No-Store-Grenzen
bleiben erhalten. Die fünf POST-Operationen betreten `withErasureWriteLock`
vor Eingabepipes und Service. Personen-/Ausweiskennungen werden nicht neu auf
UUID eingeschränkt. Öffentliche Datumswerte werden an der JSON-Grenze in ISO
umgesetzt; zusätzliche private Antwortfelder scheitern geschlossen mit 503.

`packages/contracts/src/identities.ts`, additive API-/SDK-Operationen und OpenAPI
teilen die Zod-Verträge. OpenAPI führt den tatsächlich benötigten
`Idempotency-Key` als Headerparameter. Belegt sind 42 gezielte Native-/HTTP-/
Domänenfälle und sieben SDK-Fälle. Die gemeinsame Gesamtintegration besteht
mit 70 Backendregressionen, 131 HTTP-/Browser-Schritten, 65 Rechte-/Integrations-
checks und 13 zusätzlichen echten Notlaufchecks. Die statischen Mengen und
Gesamtzahlen des vorigen Checkpoints werden nicht als neue Ergebnisse ausgegeben.

Auf Marios ausdrückliche Entscheidung erlaubt Notlauf nun eine neue
Systemadministrator-Anmeldung und die eng begrenzte Verwaltung, während
Fachbetrieb und Buchungen gesperrt bleiben. Die vorhandenen Login-/MFA-URLs
bleiben erhalten. Ein dedizierter, effektiv rechtegeprüfter Authwriter auf
dem maßgeblichen Core übernimmt ausschließlich notwendige Session-/MFA-
Schreibvorgänge; die Basisverbindungen bleiben read-only. Neu ausgestellte
Notlauf-JWTs besitzen eine feste Audience und einen mittels HKDF getrennten
Signierschlüssel. Damit scheitern sie auch an älteren Normalverifiern, die
Audience noch ignorieren. Vorhandene gültige audiencefreie Sitzungen behalten
ihre alten Leserechte, ohne dadurch neue Adminrechte oder Appaufrufe zu erhalten.

Bestehende MFA, Recovery-Locks, Credentialrevision, Widerruf und Einmalverbrauch
bleiben verpflichtend. Bootstrap-/Enrollment-Reparaturen, Browsergeräteanlage
und App-Service-Aufrufe entfallen im Notlauf. Fehlender Authwriter, gebundener
MFA-Provider oder maßgebliche Core-Datenbank ergeben eine geschlossene
Anmeldeverweigerung; es gibt keine neue Offline-Auth. Die Authrollen-/ACL-
Abnahme besteht mit 16/16 gezielten Fällen, darunter neun echte PostgreSQL-
Fälle und sieben weitere Prüfungen, ohne Skips. Die 13 echten Notlaufchecks
schließen das unveränderte Browserlogin und den Zugang zum Control Center ein.
Scope, Provisionierung, sichere Verwaltungsaktionen
und begrenzter Local-Source-Programmrollback stehen in
`verification/weiterbau-20261224/NOTLAUF-VERWALTUNG.md`.

Das neue Entry-Containment ist mit 10 Gegenproben und drei bestehenden
Loader-/Cleanup-Fällen belegt. Es prüft reale Paket-/Entrypfade vor der
Datenbankvorbereitung und erneut vor Import; es ersetzt keinen verifizierten
Installationsursprung und keine OS-Isolation. Generischer externer Add-on-Host,
übrige native Migration, Restore-Completion, Linux-/Control-Plane-Abnahme und
historische fremde Bridge-Datenkonvertierung bleiben konkrete Restaufgaben.

| Gemeinsame Schlussprüfung am 25.12.2026 | Ergebnis |
| --- | --- |
| Vollbuild und Workspace-Typecheck | Bestanden |
| Core-Tests | 556 Fälle: 555 bestanden, ein bestehender Unix-Socket-Skip, null Fehler |
| Mirror / Frontend | 15/15 und 337/337 bestanden |
| Vollständige Integration | 70 Backendregressionen, 131 HTTP-/Browser-Schritte, 65 Rechte-/Integrationschecks und 13 echte Notlaufchecks bestanden; Opsmigrationen erfolgreich |
| Finance-Migration / lokaler Finance-Upgradeplan | 12/12 und 27/27 bestanden |
| Aktuelles statisches Inventar | 514 TS-Quellen, 347 Adapterdeklarationen in 58 Dateien, 54 native Deklarationen; keine expandierte Endpoint-Paritätszählung |
| Dateierhalt gegenüber `80aa9f4` | Alle 418 Frontenddateien und 1.727 Originalreferenzdateien bytegleich; Prisma-Schema und Lockdatei unverändert |
| Isolierter finaler Typaudit | Exit 0: 570 explizite `any`, vollständige TS-Quellabdeckung, `fullyTyped=false`; Backend null konfigurierte und null Diagnosen beim vollständigen TS-Check |

Nachweise liegen unter `verification/weiterbau-20261224/final-system` und
`verification/weiterbau-20261224/final-unit`;
`verification/weiterbau-20261224/preservation.json` hält den unveränderten Dateibestand und die weiterhin
offenen historischen Gitprüfer fest. Native Deklarationen, gezielte grüne
Tests und diese lokale Gesamtabnahme ersetzen keine vollständige native
Fachmigration, OS-Isolation oder reale Linux-/Control-Plane-Betriebsabnahme.

## Ergänzung: vollständiger Datenbank-Restore, 25.12.2026

Die vorherigen offenen Restoreaussagen beschreiben den Checkpoint `84d1b4a`.
Der anschließende Weiterbau ergänzt einen hostgebundenen vollständigen
Mehrdatenbank-Restore mit PostgreSQL-Verbindungssperre, externem Journal,
vollständigem Safetybackup, transaktionalen owning Appbelegen und
Vorwärtsfortsetzung nach verlorenen Umschaltbestätigungen. Coreautoritäten,
Stüberlgeneration und bestehender Mirrorreplay werden ausdrücklich gebunden.
Aktuelle Supervisor-/Controllerbelege und Programm-Slots werden nicht
zurückgespielt. Der bestehende Restorepfad ist nach vorhandener
Administratorauthentifizierung auch im Notlauf an den getrennten
Wartungsempfänger angebunden; das Backend bekommt keine Wartungszugänge.

Vertrag, Reproduktion und Abnahmegrenzen stehen in
`verification/DATABASE-RESTORE-20261225.md`, aktuelle gemeinsame Ergebnisse in
`verification/database-restore-20261225/result.json`. Die Coreoberfläche bleibt
bytegleich. Der reale Dockerdaemon-/Windows-/Linux-Nachweis und die übrige
native Fachmigration bleiben offen; es wurde nichts veröffentlicht oder auf
einem Produktivsystem installiert.

## Nachfolgende native NFC-/Presence-Migration, 25.12.2026

Der anschließende Schritt übernimmt drei NFC-Verwaltungsoperationen, sechs
Presence-Verwaltungsoperationen und zwei öffentliche Bridge-Leseoperationen in
native NestJS-/Fastify-Controller mit den bestehenden Domänendienstinstanzen.
Frontend, kanonische und bisherige Listener-Aliase, Rollen, Fehlerformen und
HTTP-200-Erfolgsantworten bleiben erhalten. Die Pluralaliase bestehen weiterhin
nur auf Local/Emergency; die zusätzliche Administratorgrenze des verschachtelten
Alias bleibt erhalten. Emergency sperrt diese Fach-POSTs weiterhin mit 405;
die öffentliche Presence-Bridge bleibt ausschließlich auf Platform verfügbar.

Der genaue Operations-, Listener-, Auth- und Vertragsumfang steht in
[Native NFC- und Presence-Verwaltung](architecture/native-nfc-presence.md).
Gemeinsame Zod-Verträge führen zu Antwortvalidierung, OpenAPI und additiven
SDK-Methoden. Das aktuelle statische Inventar erfasst 515 TS-Quellen,
336 Adapterdeklarationen in 56 Dateien und 70 native Deklarationen
einschließlich Controller-Dekoratoren; es ist keine Endpoint-Paritätszählung.
Die zuvor dokumentierten Nachweise bleiben historische Checkpoints. Neue
gemeinsame Prüfergebnisse werden gesondert nachgetragen. Die vollständige native
Fachmigration und reale OS-/Zielsystemabnahme bleiben offen.
