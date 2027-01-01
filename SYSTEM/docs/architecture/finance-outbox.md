# Gemeinsamer Finanztransport im Core

Stand: 24. Dezember 2026. Der neue Core-Transport ist implementiert und im
nachfolgend begrenzten Runtime-Umfang lokal abgenommen. Dieses Dokument bestätigt weder eine
Gesamtfertigstellung des Bauplans noch eine Installation oder Veröffentlichung.

## Umfang und fachliche Eigentümer

Der Core-Hop von `bonni.domain-messages/v1` verwendet jetzt dieselbe versionierte
`@bonni/outbox`-Engine wie Core-PDF und Capture, mit dem Kanal `FINANCE_SYNC`.
Der bestehende öffentliche Publish-/Subscribe-/Get-/Korrelationsvertrag und die
autorisierten HTTP-Schnittstellen bleiben erhalten. Frontend und App-Verträge
werden durch diesen Schritt nicht geändert.

| Bereich | Weiterhin eigener dauerhafter Zustand |
| --- | --- |
| Stüberl | Verkaufs-/Bierdeckeldaten, Forderungs-/Zahlungs-Outbox und Settlement-Inbox |
| Kontor | Buchungen, Zahlungen, Deduplizierung und Stüberl-/Hocket-Settlement-Outboxes |
| Hocket | Event-/Bewirtungsaggregate sowie versionierte Outbox-/Inbox-Dokumente im eigenen `HocketRecord`-Delegate |
| Core | Verschlüsselte DomainMessage, technischer Versandauftrag und Zustellnachweise |

Eine App-Fachänderung und ihre lokale Outbox bleiben in derselben App-Transaktion.
Der anschließende Core-Publish speichert seinerseits DomainMessage und
Transportevent in einer Core-Transaktion. Das sind zwei dauerhafte Übergabestufen
mit Wiederholungsschutz, keine gemeinsame Transaktion über fremde Verbindungen.
App-lokale Poller, Outboxes, Inboxes und fachliche Buchungszustände bleiben bestehen.

`core.finance_outbox_events` besitzt einen eindeutigen Fremdschlüssel auf
`DomainMessage.id`. Die bestehende PDF-Tabelle `core.outbox_events` und ihr FK auf
`BackgroundPdfTask` bleiben unverändert. Gemeinsame Engine und Feldstruktur
erfordern keine gemeinsame physische App-Tabelle. Die getrennten Schemas,
Verbindungen und Runtime-Rollen erhalten keine zusätzlichen Fremdrechte.

Der aktuelle Hocket-Stand sendet zusätzlich
`bonni.finance.kontor.hocket-hospitality.reported/v1`. Der dazugehörige
Kontor-Empfänger liegt bislang nur in Hockets `integration-patches/kontor`, nicht
im aktuell geprüften Kontor-Quellstand. Eine vorhandene Core-Protokollpolicy
ersetzt diesen Empfänger nicht. Dieser Fachkanal bleibt als Integrationspunkt
offen; wartende Nachrichten gelten nicht als fachlich verarbeitet.

## Zustellung und Wiederholung

Die zwanzig bestehenden Policies ordnen Quell- und Zielmodule ausdrücklich zu.
Fünf Quellmodul-IDs verwenden vier Datenbereiche: Stüberl, Kontor, Hocket sowie
POS/Jeld. Aus einem Protokollpräfix werden keine Rechte abgeleitet.

Achtzehn Finanz-Mutations- und Bestätigungsprotokolle sind dauerhaft:
Unzugestellte Nutzdaten werden weder nach dreißig Tagen noch nach fünf
Transportfehlern verworfen. Nur diese beiden temporären Protokolle behalten TTL
und die Grenze von fünf tatsächlichen Verarbeitungsversuchen:

- `bonni.finance.stueberl.history.requested/v1`
- `bonni.finance.kontor.history.page/v1`

`DELIVERED` und ausdrückliches `REJECTED` bleiben öffentliche Endzustände.
Historisch bereits entfernte Nutzdaten werden nicht aus Hashes rekonstruiert.
Nur der zuständige Publisher darf sie bei einem identischen, vollständig
geprüften Replay für einen wiederaufnehmbaren dauerhaften Vorgang erneut liefern.
Gleicher Idempotenzschlüssel mit geändertem Inhalt bleibt ein Konflikt.

Die gemeinsame Engine verwendet eine Zwei-Minuten-Lease und exponentiellen
Backoff von einer bis höchstens sechzig Sekunden. Für einen übernommenen alten
`DELIVERING`-Datensatz wird zunächst dessen bisheriges Fünf-Minuten-Fenster
respektiert. Ein Transportversuch ist weder eine neue Buchung noch ein neuer
Zahlungseingang.

Ein Claim erzeugt in derselben Core-Transaktion einen privaten
`FinanceOutboxAttempt`. Beim Abschluss prüft der Store Event-ID, Leasetoken,
`LEASED` und die noch gültige Lease, bevor er öffentliche Daten schreibt.
DomainMessage, bisheriger öffentlicher `DomainMessageAttempt`, Transportzustand
und privater Versuch schließen gemeinsam in einer serialisierbaren Transaktion.
Ein verspäteter alter Token kann den neueren Abschluss nicht überschreiben.
Nach Prozessverlust wird der alte private Claim als `ABANDONED` nachvollziehbar;
der neue Versuch erhält eine eigene Kennung. Der App-Callback läuft außerhalb
dieser Core-Transaktion und behält seinen dauerhaften fachlichen Wiederholungsschutz.

Die öffentlichen Attemptentscheidungen `DELIVERED`, `FAILED` und `REJECTED`
bleiben Nachweise tatsächlicher Handler-/Payloadversuche. Ein technischer Claim,
fehlender aktiver Empfänger oder Prozessabbruch erfindet keinen öffentlichen Versuch.

## Request-, Event- und Versuchskorrelation

| Kennung | Herkunft und Lebensdauer |
| --- | --- |
| `originRequestId` | Technische Ursprungskennung des ersten Core-Publish; dauerhaft an DomainMessage und Event gebunden. Ein Replay ersetzt sie nicht durch die neue Request-ID. Bei altem unbekanntem Ursprung bleibt sie `null`. |
| `eventId` | Stabile `DomainMessage.id`; zugleich die Referenz des Core-Transportevents. Vorhandene CUIDs bleiben gültig. |
| `attemptId` | Private UUID je Claim, in `FinanceOutboxAttempt.id` gespeichert; von Event und Leasetoken verschieden. |
| Leasetoken | Interne Besitzprüfung für CAS/ACK/Retry; keine Diagnosekennung und kein Ersatz für `attemptId`. |

Der Zustelladapter stellt diese technischen Referenzen im Diagnosekontext für
den Handler wieder her. Outbox und Diagnosekontext stellen keine neue
Benutzerautorisierung aus. Nutzdaten, Dateiinhalte und Grants werden nicht in
die technischen Events oder Monitoralarme kopiert.

## SQL-Expand, Backfill und Spiegelung

`apps/backend/ops/migrations/20261224-core-finance-outbox.sql` ergänzt die
nullable Ursprungskennung, beide privaten Tabellen, Indizes, FKs und begrenzte
Core-Funktionen. Explizite Daten-/Funktionsrechte gehen nur an `core_user`;
fremde Default-Grants werden für diese Objekte entfernt. Die DDL wartet
höchstens eine Sekunde auf Locks. Sie führt keinen unbeschränkten historischen
Backfill aus und ändert weder App-Fachzeilen noch alte öffentliche Versuchsnachweise.

Eine SQL-Bridge erfasst auch Inserts alter Publisher atomar mit der Nachricht.
Zulässige aktive Wiederaufnahmen werden mit derselben Eventidentität verbunden;
die Bridge ersetzt niemals eine aktive neue Transportlease. Temporäre
Endzustände werden nicht pauschal wiederbelebt.

`core.backfill_finance_outbox_events(1000)` ergänzt ausschließlich fehlende
Referenzen per Anti-Join, in höchstens tausend Zeilen je Transaktion. Gesperrte
Kandidaten werden übersprungen. Der aufrufende Port setzt vor dem Aufruf Lock-
und Statementbudget auf eine Sekunde. Eine fehlende oder scheiternde Migration
wird nicht durch einen unbeschränkten Produktionsscan umgangen. Prisma-Tabellen
allein ersetzen die SQL-Bridge nicht.

Der Bridge-Trigger läuft nach dem vorhandenen Spiegel-Capture: Im gemeinsamen
Journal steht die Parent-DomainMessage vor dem Event mit ihrem Fremdschlüssel.
Beim Spiegel-Replay leitet die Reserve keine eigenen Eventzeilen ab, sondern
übernimmt die bereits im Quelljournal gespeicherten Zeilen. Unabhängige
Reserveschreiber oder das Löschen störender Journalpakete sind kein Migrationsverfahren.

Diese Replay-Prüfung erneuert nach dem SQL-Expand auf beiden Zielen ausdrücklich
die Registrierung durch `installMirrorJournal`. Die Registrierung erfasst
Tabellen und Spaltensignaturen explizit; ein DDL-Eventtrigger existiert nicht.
Neue Finance-Tabellen werden in einer bestehenden Registrierung nicht automatisch
mitgespiegelt. Der lokale Candidate-Upgradepfad erneuert jetzt nach persistentem
Disable, vollständigem Publish-/Delivery-/ACK-Drain und bestätigtem altem
Prozessende die Capture-Registrierung in denselben geschützten Transaktionen
wie Expand und Ledger. Reserve committet zuerst; Fehler und Teilcommits halten
das dauerhafte Modul-Gate geschlossen. Der Pfad besteht mit 27 direkten Fällen.

Die volle versiegelte `historyInventory` ist vom signierten `applyMigrations`-
Delta getrennt. Jeder Applydeskriptor muss byte-/hashgleich im Inventar stehen.
Echte alte Core-Ledger bleiben unverändert erhalten; fehlende oder veränderte
Historie, fremde Deskriptoren und zurückdatierte Lücken werden abgewiesen.
Unapplied Archivbrücken erhalten keinen künstlichen Ledgerbeleg. Alte All-Apply-
Ports behalten ihre Hash-/Prefixprüfung. Code-only prüft die volle Inventur
und ruft keinen SQLrunner auf.

Unterstützt ist ausschließlich `local-single-core` unter der bestehenden
Prozesslease. Sessionproben sind keine CONNECT-Fence. Unbekannte alte IPC-Versionen
und der allgemeine READY-Installer geben das Finanzupgrade nicht frei.
Linux-/Mehrprozessabnahme und historische fremde Bridge-Datenkonvertierung
bleiben offen; Zero Downtime wird nicht behauptet. Nachweis:
`docs/verification/FINANCE-UPGRADE-20261224.md`.

Backfill und Zustellung laufen unabhängig vom gemeinsamen Bestandsmonitor.
Ein Backfillfehler stoppt weder die Zustellung vorhandener Events noch deren
Überwachung. Reconcile-Ausfall/-Recovery werden gesondert gemeldet. Der Monitor
prüft normalerweise alle dreißig Sekunden und warnt bei einem ältesten offenen
Event über fünf Minuten. SQL-Ausfall und Wiederherstellung werden mit festen
Codes und technischen Aggregaten gemeldet.

## Verbindliche Grenze zur alten Core-Empfangsschleife

Die neue Tokenprüfung kann einen alten Core-Prozess, der Abschlüsse weiterhin
nur nach Message-ID schreibt, nicht nachträglich fencen. Paralleler Betrieb
alter und neuer Core-Background-Empfänger auf derselben Datenbank ist nicht
freigegeben. Für eine spätere Umschaltung gilt deshalb ausdrücklich:

1. SQL-Expand und vorhandene alte Publisher bleiben kompatibel; ihre dauerhaften
   Übergaben und App-Outboxes werden erhalten.
2. Alle tatsächlich aktiven alten Empfänger auf allen betroffenen Core-Prozessen
   dauerhaft deaktivieren und ihren vollständigen Dispose-/Drain-Abschluss
   erfolgreich abwarten. Der lokale Upgradeplan erfasst beide Seiten der
   Policies, also `app.kontorapp`, `app.stueberlapp`, `app.hocketapp`,
   `app.posapp` und den Publisher `app.jeldapp`.
3. Erst danach die neue Dispatcheraktivierung zulassen. Ein Fehler oder eine
   blockierte Deaktivierung lässt dieses Gate offen.

Die vorhandene Paketdeaktivierung setzt zuerst den Registryzustand `disabled`
und wartet danach `deactivateRuntimeModule()`. Das verhindert erneutes
Lazy-Loading. Der dynamische Loader entfernt die Route und wartet das Cleanup;
`disposeCoreCapabilities()` wartet auch `domainMessageRuntime.dispose()`.
Im alten Core stoppt dieses Dispose alle Empfangstimer und wartet sämtliche
`inFlight`-Arbeit. Die alte Delivery registriert ausdrücklich die gesamte
Zustellung einschließlich abschließender ACK-Transaktion in dieser Menge.

Quellen sind `platform/module-manager/install/module-install.service.ts`,
`loader/module-runtime.service.ts`, `loader/dynamic-module-runtime.ts` sowie die
alte `core/domain-messages/domain-message-runtime.ts` am Checkpoint `df884a6`.
Ein bloßer HTTP-Drain, Registryeintrag oder `SIGTERM` ohne diesen nachgewiesenen
Abschluss ist kein gleichwertiger Beleg. Diese Reihenfolge ist ein Releasegate,
keine hier ausgeführte Installation oder neue verteilte Eigentumslogik.

## Prüfstand und verbleibende Abnahme

Der Finance-Wrapper `npm run test:finance` besteht mit **11/11 Tests**:
sechs bisherige Transportfälle plus Rahmen sowie drei echte Hospitality-PG-Fälle
plus eigenem Rahmen. Der bisherige Transportnachweis verwendet getrennte
Core-/Kontor-Datenbanken und Runtime-Rollen sowie den unveränderten
Kontor-Hocket-Fachhandler. Nachgewiesen sind:

- `SIGKILL` nach tatsächlichem Kontor-Forderungscommit und vor Core-ACK;
  Wiederaufnahme liefert denselben persistenten Kontor-Datensatz.
- Alte Token können den neueren Abschluss nicht überschreiben: der verspätete
  ACK liefert `false`. Eine verlorene Antwort nach bereits committetem ACK
  macht den Vorgang nicht wieder zu `FAILED`.
- Acht persistierte Zustellversuche mit vorübergehenden Fehlern einschließlich
  `throw null`, anschließender Erfolg trotz siebzig Tage alter Nachricht,
  stabile Ursprungskennung und eigene, persistierte Attempt-IDs je Versuch.
- Backfill für 1.005 Nachrichten sowie echte SQL-Rechteverweigerung beim
  Monitor mit Ausfall- und Recovery-Meldung.

Der ursprüngliche Forderungsfall belegt genau eine Forderung, ein Journal-/FinanceEntry,
eine History, ein Subledgerposten, ein Fachaudit und ein Status-Outboxauftrag.
Der Zahlungseingangsbestand bleibt **null**. Das ist kein Nachweis eines
Geldeingangs, eines fertigen PDFs oder einer abgeschlossenen Invoice-API-Kette.
Die Kontor-Journalprojektion bleibt in ihrem vorhandenen fachlichen Zustand.

Der bisher fehlende Hocket-Bewirtungsempfänger ist im aktuellen Kontor gezielt
als `backend/src/modules/hocket-hospitality-service.ts` portiert und abonniert.
Protokolle, lokale Tenant-/Organisationsprüfung, Quellhash und bestehende ACLs
bleiben erhalten; keine neue Fachtabelle. Der Ownershipguard verweigert manuelle
Geld-/Stornoworkflows auch für `HOCKET_HOSPITALITY`.

`tests/finance-hospitality.integration.ts` prüft den echten Handler und die
eingeschränkte Kontorrolle: Ein zweiter PG-Client sieht den fachlichen Commit,
bevor echtes Core-`reverse.publish` den Receipt speichert und seine Antwort
gezielt verloren geht. Replay liefert denselben Receipt und dieselbe Core-ID
ohne zusätzliche Komponenten, Allocations, History, Audits oder Nummern.
Ein geänderter Quellhash scheitert mit 409. Ein echter Triggerfehler am letzten
Subledger-Write muss seinen festen Fehlermarker liefern und rollt alle Writes
samt Nummerierung zurück. Acht neue und neun bisherige Kontor-Sourcefälle
bestehen zusätzlich. Die direkte PG-Abnahme hält den ursprünglichen Core-Hinweg
absichtlich PENDING; sie erfindet keinen Dispatcher-ACK.

Damit sind zusätzlich echte Gästezahlungskomponenten und bestätigte
PaymentAllocations belegt. Ihre Projektion bleibt `LEGACY_UNRESOLVED`, der
Receipt `UNCLASSIFIED`; keine fertige Steuer-/Invoice-/PDF-/Bankgeldeingangskette.

Die isolierte SQL-Migrationsabnahme besteht mit **12/12 Tests**, ohne Skips,
einschließlich
expliziter Gegenproben unter `UTC`, `Europe/Berlin` und `America/New_York`.
Weitere Fälle prüfen Wiederholbarkeit, alte/neue Writer, atomaren Rollback,
Rechte, begrenzte Backfillseiten, Lock-/Statementbudget, unveränderten PDF-FK
und Spiegel-Replay. Einstieg: `node tools/test-finance-outbox-migration.ts`.
Die gefundene Abweichung von SQL-Zeitwerten zu Prisma-Zeitstempeln ist für diese
Fälle korrigiert; die betroffenen Prisma-Defaults beschreiben UTC ausdrücklich.
Die zusätzliche echte Re-Prisma-Push-/Ledger-Skip-Probe ist ebenfalls bestanden:
wiederholter Push aus den vier echten Modellen und ihrem Enum erhält alle sechs
UTC-Defaults und die Bridge. Der tatsächliche Ops-Ledger meldet zunächst
`applied: 1 / skipped: 0`, danach `applied: 0 / skipped: 1`. Defaults und ein
Berlin-Insert werden unmittelbar nach dem Push vor einem erneuten Opsaufruf
geprüft; die SQL-Migration verdeckt keinen möglichen Reset.

Core-Build und Typprüfung der Fortsetzung sind grün. Die Core-Units melden
517 Fälle mit 516 Erfolgen und einem Unix-Skip; 15 Mirror- und 337 Frontendfälle
bestehen. Die finale Gesamtintegration besteht mit 70/70 Backendregressionen,
80 HTTP-/Browser-Schritten einschließlich 25 neuer Kontaktabnahmen und
64 Rechte-/Integrationschecks. `verify:port` prüft 451 Backendquellen und
1.237 Ressourcen. Frühere Finanzbelege: `docs/verification/finance-transport-20261224`;
aktuelle Fortsetzung: `docs/verification/abschlussrunde-20261224`.

Der vollständige Kontor-Backendbuild besteht. Die breite Suite meldet 772 Fälle:
769 bestanden, zwei Skips und einen Fehler bei Unix-`pdf.sock` mit `EPERM`.
Es wurden dafür weder Scopeprüfungen gelockert noch neue Skips hinzugefügt.
Die erfolgreiche gezielte PG-/Transportabnahme ersetzt diese Einschränkung nicht.

Der neue Gesamtintegrationstest verwendet den offiziellen
`loadOpsMigrations`-/`runOpsMigrations`-Pfad mit echtem Ledger und Reserve vor
Primary für vier aktuelle Core-Kandidaten: Background-PDF-Tasks, Finance-Outbox,
PDF-Outbox und Registered-PDF-Workflows; beide melden `applied: 4 / skipped: 0`.
Der ungefilterte historische Ordner
verlangt weitere alte Cross-App-Rollen/-Schemas und scheitert in der frischen
isolierten Fixture korrekt an `BASE_CONTRACT_INVALID`. Weder Produkt-Runner
noch Rechte oder Prüfungen werden dafür gelockert. Die Migration aller
historischen Cross-App-Brücken bleibt Teil der weiteren Betriebs-/Migrationsmatrix.

Die unterstützte App-/Core-/SDK-Kombinationsmatrix, Linux-/Mehrprozessabnahme,
historische fremde Bridge-Datenkonvertierung und der reale Restoreabschluss
bleiben offen. Dauerhafte Realtimezustände sind für Stüberls Open-Tabs umgesetzt
und geprüft, bleiben aber mit `generationReady=false` gesperrt. Generische
externe Add-on-OS-Isolation, übrige native Domänen, allgemeine Ablagebereinigung
sowie Caddy-/Agent-/Control-Plane-Ausfälle sind nicht abgeschlossen.

Portabler Runtime-Testeingang:

```sh
BONNI_FINANCE_TEST_KONTOR_ROOT=/absoluter/Pfad/KontorApp npm run test:finance
```

Nur ein temporärer Kontor-Client wird erzeugt; das App-Prismaschema bleibt
unverändert. Hospitality verwendet die gezielte lokale TS-Fortsetzung auf
dieser ursprünglichen Kontor-Basis:
`ecdbc1b316a9812ab422dbe604185850b9c6cdd9`; Models-SHA256:
`c75dce0e8dbba8672fd679881dbb269e9b6346d1dfc800cd3183328824da2b82`.

Finale gemeinsame Ergebnismatrix: `docs/verification/abschlussrunde-20261224/result.json`.
