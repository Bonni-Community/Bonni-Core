# Bonni Core – Abschlussmatrix zum Bauplan

**Lokaler Abnahmestand vom 25. Dezember 2026. Keine Gesamtfertigmeldung und keine Releasefreigabe.**

Geprüfte Ausgangsbasis: Core-Commit `d8d5128` nach Abschluss der gemeinsamen
PDF-Outbox, ergänzt um die anschließend geprüften Runtime-/Diagnose-Portierungen,
Finanznachrichten-Dauerhaftigkeit und Migrations-Lockbudgets. Die anschließende
gemeinsame Finanz-Core-Zustellung ist implementiert und im unten begrenzten
Forderungs-/Transportumfang lokal geprüft. Re-Prisma-Push-/Ledger-Skip-Probe,
Gesamtintegration und Workspace-Typprüfung dieses Finanz-Checkpoints sind bestanden.
Die folgende Fortsetzung ergänzt native Kontakte, den sicheren lokalen Finanzupgradeplan,
Hockets Bewirtungsempfänger und Stüberls dauerhaften Open-Tabs-V2-Bereich.
V2 bleibt mangels echtem Restoreabschluss ausdrücklich gesperrt.
Der aktuelle Weiterbau ab Core `80aa9f4` ergänzt acht native Identitäts-
operationen, Entry-Containment und die ausdrücklich gewünschte Notlauf-
Adminanmeldung mit begrenzter Verwaltung. Build, Typcheck sowie die unten
genannten gemeinsamen Unit-/HTTP-/Browser-/PG-Prüfungen bestehen. Der aktuelle
isolierte Typaudit besteht mit 570 expliziten `any`, vollständiger TS-
Quellabdeckung und weiterhin `fullyTyped=false`. Vorige Gesamtzahlen bleiben
ihrem damaligen Checkpoint zugeordnet.
Der historische Dateiname des Bauplans
enthält `x`; der Produktname bleibt Bonni Core.

Diese Prüfung unterscheidet implementierten Code, vorhandene Testnachweise und
noch ausstehende Betriebsabnahme. Eine installierte Bibliothek, ein Decorator,
ein Manifestfeld oder ein Containerprofil allein gilt nicht als Zielerfüllung.
Der ursprüngliche Quellenabgleich wurde um die neuen Implementierungen und
ihre konkreten Prüfungen ergänzt. Der zugehörige Abschlussnachweis liegt unter
`docs/verification/completion-20261224/README.md`.

## Quellen und Reichweite

- Verbindliche Grundlage: `docs/bauplan/Bonni-Core-x-Bauplan-20261223.md`.
- Core-Quellen und Nachweise liegen in diesem Repository.
- Aktuelle dokumentierte Kontor-/Capture-Quellen: die getrennten Arbeitskopien
  `../queue-work/KontorApp` und `../queue-work/Capture`.
- Aktuelle Stüberl-Fortsetzung: `../realtime-work/StueberlApp`, mit byteweise
  geprüftem ursprünglichem Quellbaum und lokalem synthetischem Importcheckpoint.
  Serververwaltung und ältere Referenzen liegen zusätzlich unter
  `../apps-addons-source`. Keine dieser Quellen beweist einen Linux-Installationsstand.
- Queue-Nachweise: `docs/verification/kontor-queue-20261224`,
  `docs/verification/outbox-20261224` und Capture
  `docs/verification/QUEUE-20261224.md`.
- Neuer Finanz-Core-Umfang, Umschaltgrenze und verbleibende Prüfungen:
  `docs/architecture/finance-outbox.md`. Echter Core-/Kontor-Wrapper jetzt 11/11
  einschließlich Hospitality3+Rahmen; isolierte SQL-Migration: 12/12 ohne Skips, mit drei
  Zeitzonen und tatsächlichem Re-Prisma-Push samt Ledger-Skip.
  Der lokale Upgradeplan schließt den begrenzten Einprozess-Übergang mit 27 Fällen;
  Linux-/Mehrprozessabnahme und vollständige Fachketten bleiben offen. Frühere Nachweise stehen in
  `docs/verification/finance-transport-20261224`.

Statuswerte: **belegt** bezeichnet den genannten konkreten Teilumfang;
**teilweise / Code offen** bezeichnet fehlende Umsetzung;
**Pflichtnachweis offen** bezeichnet fehlenden Test trotz vorhandener Ansätze;
**Betriebsabnahme offen** bezeichnet die zusätzliche Prüfung auf dem Zielsystem.

Abgekürzte Core-Pfade wie `core/...` liegen unter `apps/backend/src/core`.

## Abgeschlossener lokaler Prüfstand vor dem Weiterbau ab `80aa9f4`

Aktuelle Teilnachweise: `docs/verification/abschlussrunde-20261224/result.json`,
`FINANCE-UPGRADE-20261224.md`, `REALTIME-OPEN-TABS-20261224.md` und
`STUEBERL-REALTIME-POSTGRES-20261224.md` unter `docs/verification`.
Die frühere Gesamtintegration mit 55 HTTP-Schritten bleibt dem Finanz-Checkpoint
`docs/verification/finance-transport-20261224` zugeordnet. Die damalige finale Fortsetzung
besteht mit 80 HTTP-Schritten; Teilprüfungen sind keine Gesamtfreigabe des Bauplans.

| Prüfung | Belegtes Ergebnis |
| --- | --- |
| Vollbuild, Backendbuild nach UTC-/`dbgenerated`-Korrektur, finaler Workspace-Typecheck | Bestanden |
| Core-Units der Fortsetzung | 517 Fälle: 516 bestanden, ein Unix-Skip |
| Native Kontakte / SDK | 9 gezielte Fälle bestanden; zwölf native Service-Routen, gemeinsame Zod-Verträge und OpenAPI-Methoden auf gemeinsamen Pfaden |
| Lokaler Finanzupgradeplan | 27/27 bestanden; vollständige historische Inventur getrennt vom signierten Apply-Delta, echte Altledger-/Mirror-/Rollback-Prüfungen |
| Stüberl Open-Tabs-V2 | 9 echte PostgreSQL-, 15 Core- und 11 App-Fälle bestanden; `generationReady=false`, kein Restoreabschluss behauptet |
| Mirror / Frontend | 15 / 337 bestanden |
| Finance-Wrapper | 11/11: bisherige sechs Transportfälle plus Rahmen sowie drei echte Hospitality-PG-Fälle plus eigener Rahmen |
| Finance-Migration | 12/12, keine Skips; drei Zeitzonen und tatsächlicher Re-Prisma-Push mit anschließendem Ledger-Skip |
| Finale Gesamtintegration | Exit 0: 70/70 Backendregressionen, 80 HTTP-/Browser-Abnahmeschritte einschließlich 25 neuer Kontaktabnahmen, 64 Rechte-/Integrationschecks |
| Kontor vollständig | Backendbuild bestanden; 772 Fälle: 769 bestanden, zwei Skips und ein Fehler bei Unix-`pdf.sock` mit `EPERM`; keine Scopeänderung und kein neuer Skip |
| Stüberl vollständig | Finaler Build/Typecheck/Test/Frontend/Desktop Exit0; Source/Runtime/Architektur49/49, Frontendkette50 Schritte/82 Nodefälle, Desktop31 |
| Finale Erfassung / Typaudit | 510 aktive Quellen, 355 Adapterdeklarationen/59 Dateien, 44 native Deklarationen einschließlich Controller-Dekoratoren. 574 explizite `any`, vollständige TS-Quellabdeckung, `fullyTyped=false`; keine konfigurierten TS-Diagnosen |
| Core-Kandidatenmigrationen | Vier aktuelle Core-Opsmigrationen über offiziellen Runner/Ledger; Reserve vor Primary, beide `applied: 4 / skipped: 0` |
| `verify:port` | 451 Backendquellen und 1.237 Ressourcen bestanden |

Der Gesamtintegrationstest wählt ausdrücklich Background-PDF-Tasks,
Finance-Outbox, PDF-Outbox und Registered-PDF-Workflows aus dem offiziellen
Migrationsbestand. Der ungefilterte historische Ordner benötigt weitere alte
Cross-App-Rollen/-Schemas und scheitert in der frischen isolierten Fixture
korrekt an `BASE_CONTRACT_INVALID`. Der neue rückwärtskompatible Runnerplan prüft die volle historische Inventur,
führt aber nur das signierte Delta aus. Rechte und SQL-Hashprüfungen bleiben
erhalten. Ein allgemeines Upgrade sämtlicher historischer Cross-App-Brücken
ist durch diesen Kandidatentest nicht belegt.

Für den begrenzten lokalen Candidate-Pfad existiert jetzt ein geprüfter
Schema-/Capture-Übergang: fünf Finanzteilnehmer persistent deaktivieren und
Publish-/Delivery-/ACK-Arbeit drainen, bestätigtes altes Prozessende verlangen,
beide Ledger prüfen, alte Mirrorpakete entleeren, Coretabellen sperren und
Expand/Ledger/Capture in denselben Transaktionen erneuern. Reserve committet
zuerst; Fehler und Teilcommits halten das dauerhafte Modul-Gate geschlossen.
`historyInventory` enthält den vollständigen versiegelten SQL-Bestand,
`applyMigrations` nur das deklarierte Delta. Identische alte Core-Ledger werden
akzeptiert und unverändert erhalten; fehlende oder veränderte Dateien, fremde
Applydeskriptoren und zurückdatierte Lücken werden abgewiesen. Unapplied alte
Brücken erhalten keinen künstlichen Ledgerbeleg. Default-All-Apply bleibt
rückwärtskompatibel mit seinen bisherigen Hash-/Prefixprüfungen.

Dieser Pfad gilt ausschließlich für einen leaseverwalteten lokalen Core.
Sessionproben sind keine PostgreSQL-CONNECT-Fence. Unbekannte alte IPC-Versionen,
weitere oder entfernte Coreprozesse und der allgemeine READY-Installer geben
das Finanzupgrade nicht frei. Zielsystem-/Linux-Abnahme und allgemeine
historische Cross-App-Datenkonvertierung bleiben offen; Zero Downtime oder
parallele alte/neue Core-Empfänger werden nicht behauptet.

## Gezielt ergänzter Weiterbau ab Core `80aa9f4`

| Delta | Belegter Teilumfang | Noch ausstehend |
| --- | --- | --- |
| Native Personenidentitäten/Ausweise | Acht vorhandene Service-Operationen mit gemeinsamer Zod-Ein-/Ausgabe, SDK und OpenAPI einschließlich Idempotency-Key; 42 gezielte Native-/HTTP-/Domänenfälle und 7 SDK-Fälle bestanden, echte Listenerabnahme im gemeinsamen 131-Schritte-Lauf | Übrige native Fachmigration und vollständige unterstützte Releasekombinationen |
| Tatsächliche Alias-/Authmatrix | Canonical auf allen drei Listenern, bisheriger Plural nur Local/Emergency und bestehender verschachtelter Adminalias auf allen Listenern; Erasure-Schreibsperre vor Pipes/Service, Emergency-Fach-POST weiterhin 405 | Übrige native Benutzer-/Profil-/Rechte-/Authdomänen |
| Entry-Containment | 10 neue Pfad-/Dateisystem-/Loader-Gegenproben und 3 bestehende Loader-/Cleanup-Fälle bestanden; Prüfung vor DB-Vorbereitung und erneut vor Import | Verifizierte Installations-/Staging-Herkunft, Vertrauensentscheidung und generischer eingeschränkter externer OS-Host |
| Notlauf-Authentifizierung und Verwaltung | Dedizierter maßgeblicher Core-Authwriter bei read-only Basis, bestehende MFA, getrennte JWT-Audience/Signatur, begrenzte Verwaltungs- und Local-Source-Rollbackpfade; ACL16/16 mit 9 echten PG-Fällen und 7 weiteren Prüfungen, ohne Skips; 13 echte Notlaufchecks einschließlich Browserlogin/Control Center bestanden | Echte Zielsystem-/Linux-Abnahme. Kein Datenbankrestore oder Docker-Programmrollback freigegeben |

| Gemeinsame Schlussprüfung am 25.12.2026 | Ergebnis |
| --- | --- |
| Vollbuild und Workspace-Typecheck | Bestanden |
| Core-Tests | 556 Fälle: 555 bestanden, ein bestehender Unix-Socket-Skip, null Fehler |
| Mirror / Frontend | 15/15 und 337/337 bestanden |
| Vollständige Integration | 70 Backendregressionen, 131 HTTP-/Browser-Schritte, 65 Rechte-/Integrationschecks und 13 echte Notlaufchecks bestanden; Opsmigrationen erfolgreich |
| Finance-Migration / lokaler Upgradeplan | 12/12 und 27/27 bestanden |
| Statische Erfassung | 514 TS-Quellen, 347 Adapterdeklarationen in 58 Dateien, 54 native Deklarationen; keine expandierte Endpoint-Paritätszählung |
| Dateierhalt | Alle 418 Frontenddateien und 1.727 Originalreferenzdateien gegenüber `80aa9f4` bytegleich; Prisma-Schema und Lockdatei unverändert |
| Isolierter finaler Typaudit | Exit 0: 570 explizite `any`, vollständige TS-Quellabdeckung, `fullyTyped=false`; Backend null konfigurierte und null Diagnosen beim vollständigen TS-Check |

Die Nachweise dieser Runde sind unter `../verification/weiterbau-20261224`
in `final-system` und `final-unit` gesichert; `preservation.json` hält
Dateierhalt und unveränderte historische Herkunfts-/Syncgates fest. Die
vorherige Tabelle mit 80 HTTP-Schritten und 64 Rechtechecks bleibt ein früherer
abgeschlossener Checkpoint.

Marios ausdrückliche Entscheidung für diese Runde ist: Das Notlaufbackend
bleibt erreichbar, erlaubt eine neue Systemadministrator-Anmeldung und die
gesicherte Verwaltung; normale Apps und Buchungen bleiben bis zur gesicherten
Umschaltung gesperrt. Die Basisdatenbankverbindungen werden dafür nicht allgemein
schreibbar. Ein getrennt provisionierter Authwriter besitzt ausschließlich
notwendige Session-/MFA-/Anmeldeschreibrechte auf demselben maßgeblichen Core.
Neue Anmeldung prüft die tatsächliche aktive Adminautorität vor Challenge und
in der abschließenden Sessiontransaktion. Vorhandene gültige audiencefreie
Sitzungen behalten ihre Leserechte; ihre Leseantwort erzeugt keine neue
Adminautorität, Autoreparatur oder Appausführung.

Neue Notlauf-JWTs verwenden `bonni.emergency-admin/v1` sowie einen festen,
mittels HKDF getrennten Signierschlüssel. Deshalb akzeptiert auch ein alter
Normalverifier ohne Audienceprüfung ihre Signatur nicht. Bestehende MFA,
Einmalverbrauch, Providerbindung, Credentialrevision und Recovery-Lock bleiben
erhalten. Fehlender Authwriter, gebundener MFA-Provider oder maßgeblicher Core
führen zur geschlossenen Verweigerung; es gibt keine neue Offline-Auth und
keinen stillen Rückfall auf eine lokale Datenbankkopie.

Die sichere Verwaltungsmenge umfasst Status-/Sicherungslesen, technische
Diagnose, reinen Datenbank-Ping, Sicherungsvalidierung und ausschließlich den
bestehenden beleggebundenen Local-Source-Programmrollback. Dieser verwendet
weiterhin den vorhandenen Supervisor, seine Instanz-/Monitorbindung, Hold-/
Generations-CAS, SafetyBackup und Stop-/Fencing-Regeln. Eine HTTP-Annahme ist
kein Restoreabschluss oder bereits vollzogener Writerstopp. Datenbankrestore,
Full-Sync/Replay-Freigabe, Fachschreiben und Docker-Programmrollback bleiben
gesperrt. Provisionierung, genaue Pfade, Quellen und Aussagegrenzen stehen in
`../verification/weiterbau-20261224/NOTLAUF-VERWALTUNG.md`; die Identitätsmatrix
in `../NATIVE-UMBAU.md`.

## Matrix der Abschnitte 1–12

| § | Ziel und belegter Teil | Konkrete Quellen / Tests | Noch offen |
| --- | --- | --- | --- |
| 1 | NestJS/Fastify, TypeScript, PostgreSQL/Prisma, Winston und Polyrepos vorhanden; PDF nutzt Redis/BullMQ. Layout-/Asset-Erhalt ist belegt; Realtime ändert technische Hooks. | Core-/Stüberl-JSX-Markup sowie 80/124 Style-/Assetdateien bytegleich gemäß `abschlussrunde-20261224/frontend-preservation.json`; Draft-/Korbtests. | **Teilweise.** Gemeinsames Caddy-/Core-/Agent-Betriebsprofil, Linux-Ausfallnachweis und vollständige Polyrepo-Releasekombinationen fehlen. |
| 2 | Gemeinsame Zod-DTOs, Antwortprüfung, OpenAPI und SDK für ausdrücklich migrierte Bereiche; zwölf Kontakte-, acht Identitäts- und drei Open-Tabs-V2-Operationen. | `packages/contracts/src/{api,contacts,identities,realtime}.ts`; `packages/sdk`; Kontakt- und Identitäts-/SDK-Tests; gezielte und gemeinsame Nachweise oben. | **Abdeckung offen.** Übrige Fachverträge, vollständige alte/neue App-/SDK-Kombinationen und Veröffentlichung bleiben offen. SDK ist weiterhin privat. |
| 3 | Metadaten, Realtime, Health, Runtime, Diagnose, zwölf Kontakte- und acht Identitätsoperationen verwenden native Nest-Controller/DTOs und injizierte Services. Kontakte und Identitäten verwenden dieselbe Domänenservice-Instanz wie ihr Modulport; alte Fachrouter sind entfernt. | `system/native/{contacts,identities}.module.ts`; gezielte Native-/SDK-Tests und echte Listenerfixtures; Alias-/Authmatrix in `../NATIVE-UMBAU.md`. | **Weitere Fachmigration offen.** Anmeldung/MFA bleibt trotz enger Notlauf-Erweiterung Adapter; Rechte/Profile, Storage, Installation, Backup und weitere Systemdomänen bleiben zu portieren. Historische AST-/Any-Zahlen sind kein Endpoint-Fertiggrad oder Volltypisierungsnachweis. |
| 4 | Capture besitzt begrenzte Registrierungs-/Autorisierungsports und eigenes Host-/Parserprofil. Der dynamische Loader prüft Paket-/Entry-Containment vor Vorbereitung und erneut vor Import. | Capture-Brücke und Host-/Parser-/Lifecycle-Tests; Entry-Containment 10 neue + 3 bestehende Fälle, genaue Reichweite in `../verification/MODULE-ENTRY-CONTAINMENT-20261224.md`. | **Generische Isolation fehlt.** Vor `import(entry)` fehlen allgemeine verifizierte Installations-/Staging-Herkunft und Core-eigene Vertrauensentscheidung. Fremdcode benötigt echte freigegebene OS-Isolation mit begrenztem IPC/HTTP; Childprozess allein genügt nicht. `bwrap` scheitert hier mit `EPERM`; keine Isolation vorgetäuscht. |
| 5 | Core-DomainMessage-Hop nutzt `@bonni/outbox`/`FINANCE_SYNC`; 18 dauerhafte und zwei temporäre Protokolle. App-Fachoutbox/Inbox/HTTP bleiben erhalten. Hocket-Bewirtungsempfänger ist im aktuellen Kontor portiert und abonniert. | Finance-Wrapper 11/11; `tests/finance-hospitality.integration.ts`: Receipt-Antwortverlust nach echtem Kontorcommit, exaktes Replay, Hashkonflikt409 und tatsächlicher Triggerrollback aller Komponenten/Zähler/History/Audits/Allocations. | **Begrenzter Geschäftsumfang.** Forderungsnachweis bleibt ohne Zahlung; Hospitality ergänzt echte bestätigte Gästezahlungskomponenten, weiterhin `LEGACY_UNRESOLVED`/`UNCLASSIFIED`. Kein fertiger Steuer-/Geld-/PDF-/Invoice-API-Gesamtbeleg. Lokaler Upgradeplan ist geprüft; allgemeiner Mehrprozessbetrieb nicht freigegeben. |
| 6 | Ausschließlich `stueberl.bar.open-tabs` besitzt V2 mit dauerhafter BIGINT-Revision/streamId, atomarem Fachwrite+Historie+Outbox, konsistentem RepeatableRead-Snapshot und geordneten Invalidierungsdeltas. Gemeinsame Engine, 24h-Historie, 1000er-Seiten/Puffer und technischer Hostadapter sind umgesetzt. V1 bleibt erhalten. | `REALTIME-OPEN-TABS-20261224.md`; `STUEBERL-REALTIME-POSTGRES-20261224.md`; 9 PG-, 15 Core-, 11 App-Fälle; Nichtüberschreiben neuerer Daten, Offline/Reconnect und unveränderte Draftzustände geprüft. | **Aktivierung gesperrt.** `generationReady=false`: echter Restore-/Clone-/Cutover-/Spiegelwiederherstellungs-Abschlussport mit gefenceter Rotation fehlt. V2 antwortet bis dahin `REALTIME_RESTORE_GENERATION_UNCONFIRMED`; kein Env-/Neustart-Bypass. Andere Bereiche sind dadurch nicht versioniert. |
| 7 | Dauerhafte registrierte Kontor-Fortsetzung, SQL-Rekonstruktion nach Redis-Verlust, frische Sitzungs-/Grantprüfung, einmaliger Fach-Commit und Artefakt-Replay sind implementiert. Capture ist alleiniger Dokumentparserpfad der neuen Queue. | `registered-pdf-jobs.ts`, `job-authority-context.ts`, `module-capture-documents.ts`; Kontor `inbox-{documents,capture-merge}.ts`; Capture `document-jobs.ts`, Parser-Client/-Broker; 12 Registered-Tests, 11 PDF-Outbox-Tests, 7 verbundene Tests in den gesicherten Schlussprotokollen. | **PDF-Codeumfang belegt; Betrieb offen.** Reale netzlose Container-/IPC-/Ressourcenprovokation und Maximallast fehlen. Die breitere OCR-Auftragskette ist nicht allein durch den erlaubten Wert `operation: 'ocr'` oder einen Kanal implementiert. Der verbundene Test verwendet interne Transportverdrahtung und einen Renderer im Testprozess. |
| 8 | Core-Medien und Capture prüfen tatsächliche Dateisignaturen und Größen; Capture begrenzt PDF-/Bildverarbeitung. Capture besitzt registrierten Dokumentbereich, Quarantäne, Referenzwiederprüfung, Cursor, Trockenlauf und 24-h-/30-Tage-Werte. | `core/media/module-media-runtime.ts:318ff`; Capture `processing/document-jobs.ts`, `parser/inbox-pdf-renderer.ts`, `document-cleanup.ts`; `document-parser.test.ts`, `document-cleanup.test.ts`. | **Capture-Korrektur lokal belegt; Reichweite offen.** Zwei vorherige vollständige Negativinventuren je Objekt, vollständiges diskbasiertes Inventar vor Aktionen und Verwerfen fehlgeschlagener Evidenz sind mit 26 Regressionen geprüft. Der 256er-Diskindex bleibt begrenzt; höchstens eine Datenaktion je Lauf kann große Rückstände langsam abbauen. Core-/andere App-Ablagen haben noch keinen nachgewiesenen gemeinsamen registrierten Waisenabgleich. |
| 9 | Fastify erzeugt Request-IDs; der Alias `X-Request-Id` bleibt erhalten. Winston nutzt AsyncLocalStorage. Im neuen Finanz-Core-Hop bleiben ursprüngliche `originRequestId`, stabile Event-ID und getrennte persistierte Attempt-UUIDs zuordenbar; Leasetokens sind keine Diagnosekennungen. Gemeinsamer Outbox-Monitor und separate Reconcile-Alarme sind eingebunden. | `core/logger/{diagnostic-context,diagnostic-journal,logger}.ts`; `core/domain-messages`; `tests/finance-outbox.integration.ts`; bisherige HTTP-/PDF-/Capture-Traceprüfungen. | **Finance-Core-Teilumfang belegt; Gesamtumfang offen.** Wrapper 7/7 prüft stabile Ursprünge, eigene persistierte Attempt-IDs über Wiederholungen und echte Monitor-Rechteverweigerung mit Recovery. Vollständige Überwachung wartender Autorisierung, Socketabbrüche und aller Waisenbestände sowie Control-Plane-Abschalttest während Kassenbuchungen fehlen weiterhin. |
| 10 | Finance-SQL erweitert alte Publisher atomar, hält PDF-FK und 1000er/1s-Backfill. Zusätzlich lokaler Candidate-Upgradeplan mit vollständiger Historieninventur, signiertem Delta und gemeinsamem SQL-/Capture-Commit. | Migration 12/12; Runtime-Backfill1005; Upgrade27/27 einschließlich echter Altledger, Reserve-vor-Primary, Capturefehler/Teilcommit und Wiederholung; All-Apply-Hash/Prefix sowie Lockbudget1s geprüft. | **Nicht global erfüllt.** Nur `local-single-core`, keine CONNECT-Fence und keine allgemeine READY-Freigabe. Linux-/Mehrprozessabnahme, Restoreabschluss, alle Appversionen und historische fremde Bridge-Datenkonvertierung bleiben offen. |
| 11 | Gemeinsame Engine-Startwerte gelten nun auch für den implementierten Finance-Core-Hop: zwei Minuten Lease, exponentieller Backoff 1–60 Sekunden und Rückstandswarnung über fünf Minuten. App-lokale Regeln und alte übernommene Leases bleiben gesondert sichtbar. | Gemeinsames Paket `@bonni/outbox`; `finance-outbox-store.ts`, `finance-outbox-coordinator.ts`; bisherige Core-/Capture-Queue und Einzelmatrix unten. | **Teilweise; Finance-Core-Transport lokal geprüft.** Open-Tabs-V2-Historie/Puffer sind geprüft, die Restorefreigabe bleibt geschlossen. Das DDL-Lockbudget der expliziten Skriptpfade bleibt eine Sekunde. Containerwerte sind Konfiguration, kein Nachweis wirksamer Grenzen auf Linux. |
| 12 | Für Core, PDF-Outbox und Kontor/Capture liegen echte lokale Gesamt-, Datenrechte-, Ausfall-, Deduplizierungs- und Browsernachweise vor. Herkunftsreferenz blieb unverändert. | `docs/verification/outbox-20261224/README.md` und `system/*`; Queue-Prüfberichte; `tests/full-core.integration.ts`, `rights-and-integrations.integration.ts`; `preservation.json`. | **Gesamtabnahme offen.** Pflichtfälle zum echten Restoreabschluss, allgemeiner Fremdcodeisolation, vollständiger Finanzzustellung, allgemeiner Core-/App-Storagebereinigung und Control-Plane-Ausfall fehlen. Fehlende historische Git-Objekte verhindern weiterhin Herkunfts-/Syncprüfer; keine vollständige grüne Abschlusskette oder Veröffentlichung behaupten. |

## Konkrete kritische Anschlussarbeiten

1. **Restore-Completion für Open-Tabs-V2:** Die dauerhafte Apprevision,
   gemeinsame Outbox, Snapshot-/Delta-Verträge, Hostpuffer und Reihenfolge sind
   implementiert und lokal geprüft. Jetzt muss der echte Restore-/Clone-/
   Cutoverprozess bei stillgelegten Writern die gefencete Generationsrotation
   und kanonische Wiederanbindung belegen. Bis dahin bleibt `generationReady`
   ausdrücklich false. Ein Neustart ist kein Restorebeleg; andere Datenbereiche
   und allgemeine Backup-/Rollback-Abnahme bleiben separat.
2. **Externe Add-ons:** Vertrauensentscheidung vor `import(entry)` treffen,
   aus Installations-/Freigabepolitik und nicht aus selbst deklarierten
   Manifestrechten ableiten. Fremden Code nur über eingeschränkten Host und
   erlaubte IPC-/HTTP-Verträge ausführen. Capture ist ein konkreter Sonderfall,
   kein generischer Hostnachweis. Ein später abgewiesenes Entry darf vorher
   keinen Code im Core-Prozess ausführen.
3. **Finanztransport:** Der gemeinsame Core-Hop ist implementiert; seine echte
   Runtime-Abnahme besteht mit 7/7 (sechs Unterfälle plus Rahmen): getrennte
   Core-/Kontor-Datenbanken, Prozessabbruch vor ACK, Tokenkonkurrenz,
   ACK-Antwortverlust, acht Versuche trotz siebzig Tage alter Nachricht, Trace
   und Monitor-Recovery. Belegt ist eine Forderung mit genau einem Journal,
   History, Subledgerposten, Fachaudit und Statusoutbox; Zahlungen bleiben null.
   Fach-Outboxes/Inboxes und ihre lokalen Versandpfade bleiben erhalten.
   `core.outbox_events` bleibt durch seinen PDF-FK beschränkt; der neue
   Core-Hop verwendet `core.finance_outbox_events` mit DomainMessage-FK.
   Achtzehn Finanzprotokolle sind dauerhaft, nur die beiden History-Protokolle
   behalten TTL und fünf Verarbeitungsversuche. Frühere fehlende Nutzdaten
   dürfen nur durch den zuständigen identischen Publish erneut geliefert werden.
   Vor neuer Aktivierung alle aktiven alten Empfänger auf allen Core-Prozessen
   dauerhaft deaktivieren und Dispose/Drain einschließlich ACK erfolgreich
   abwarten; gemischte alte/neue Worker sind nicht freigegeben. Der aktuelle
   Kontor-Stand enthält jetzt den gezielt portierten Bewirtungsempfänger. Seine
   drei echten PG-Fälle plus Rahmen prüfen Receiptverlust/Replay, Hashkonflikt
   und vollständigen Triggerrollback. Der lokale Umschaltplan ist mit 27 Fällen
   geprüft; allgemeiner Mehrprozess-/Linux-Betrieb bleibt offen. Details: `finance-outbox.md`.
4. **Cleanup:** Die beiden gefundenen Capturefehler sind korrigiert: private
   vollständige Generationen, objektbezogene zwei vorherige Negativinventuren,
   Verwerfen fehlgeschlagener Evidenz und begrenzte Diskindexseiten. Zusätzliche
   Regressionen prüfen spätes DB-/FS-Versagen, Neustart, Referenzrennen,
   Recovery-Fenster, Clock und Konfliktzählung. Der konkrete Capturebereich ist
   lokal mit 26 Cleanup- und der vollständigen Backend-/Hostsuite geprüft;
   große Rückstände bleiben wegen einer Datenaktion je Lauf langsam.
   Core-/App-Ablagen nur über registrierte Bereiche ergänzen, nicht rekursiv pauschal.
5. **Diagnose:** Request-/Event-/Attempt-Korrelation ist für den Finance-Core-
   Hop mit dem echten Runtime-Wrapper geprüft: unveränderter Ursprung und
   getrennte persistierte Versuchskennungen bleiben über Wiederholungen erhalten;
   Leasetokens ersetzen keine Attempt-IDs. Andere Folgeprozesse sowie die
   Überwachung aller wartenden/fehlgeschlagenen Jobs, Socketabbrüche und
   Bestandsintegritätsfehler bleiben zu ergänzen.
6. **Migrationen:** Die expliziten allgemeinen Ops-/Domain-/App-Upgradepfade
   verwenden nun eine Sekunde Lockbudget, auch nach dem Enum-Zwischencommit.
   Reale PostgreSQL-Locks prüfen Ops- und Domain-DDL sowie App-Advisory-Lock,
   Rollback ohne Datenverlust und erfolgreichen Retry. Für die Finance-Expand-
   Migration sind alte/neue Writer, atomarer Rollback, begrenzte Anti-Join-
   Seiten, Rechte und Mirror-Replay als eigene echte SQL-Abnahme vorhanden.
   Finance-Migration einschließlich drei Zeitzonen und echtem Re-Prisma-Push/
   Ledger-Skip besteht mit 12/12. Der lokale Einprozess-Übergang samt Disable,
   ACK-Drain, bestätigtem Prozessende und Captureerneuerung besteht mit 27 Fällen.
   Mehrprozess-/Zielsystem- und historische Cross-App-Datenmigrationen bleiben offen.
7. **Native Domänen/SDK:** Inventar pro abgenommener Domäne nachführen, konkrete
   Verbraucher und verbleibende Adapter benennen; generierte Hüllen entfernen.
   Fehlende Fachverträge, Antwortvalidierung und SDK-Methoden ergänzen. Die
   unterstützten App-/SDK-Versionen als echte Kombinationen prüfen. Neue native
   Runtime-/Diagnosearbeiten sind im Schlussnachweis erfasst.

## Startwerte aus §11

| Vorgabe | Tatsächlicher Stand am geprüften Ausgangscheckpoint |
| --- | --- |
| Dateiabgleich 15 Minuten / zwei vollständige Abgleiche | Capture-Timer und vollständige diskbasierte Generationen mit zwei vorherigen Negativnachweisen je Objekt und Fehlersperre sind lokal geprüft. Eine Generation kann mehrere Läufe brauchen. |
| Quarantäne nach 24 Stunden / Löschung nach 30 Tagen Quarantäne | Capture-Konstanten und Zeitgrenzentests vorhanden; keine allgemeine Core-/App-Ablageabdeckung. |
| Warnung ab 100 bestätigten Waisen; fehlende Dateien separat | Capture zählt über vollständig validierte Generationen und warnt seitenübergreifend; 100-Waisen-Fall geprüft. Allgemeine Core-/App-Abdeckung bleibt offen. |
| Outbox-Warnung über fünf Minuten | Gemeinsames Paket für Core-PDF/Capture und neuen Finance-Core-Hop eingebunden; Finance-Wrapper 7/7 bestanden. Backfillfehler werden unabhängig gemeldet. |
| Zustell-Lease zwei Minuten | Gemeinsame neue Zustellung für PDF, Capture und FINANCE_SYNC zwei Minuten. Bei alten übernommenen DELIVERING-Zeilen wird zunächst das bisherige Fünf-Minuten-Fenster respektiert. |
| Backoff 1–60 Sekunden exponentiell | Gemeinsame Engine auch für den implementierten Finance-Core-Hop; App-lokale Versandpfade bleiben separat. Finance-Wrapper 7/7 bestanden. |
| PDF/OCR höchstens fünf Bearbeitungsversuche | Konkreter PDF-/Capture-Pfad implementiert; Transportbudget separat. Kein daraus abgeleiteter allgemeiner OCR-Fertigstatus. |
| Ein Parser je Worker | BullMQ-Concurrency 1 und Brokergrenzen vorhanden; Mehrinstanz-/Lastabnahme offen. |
| 512 MiB / 1 CPU / 32 Prozesse / 256 MiB temporär | Compose-Profil setzt 512 MiB, 1 CPU, 32 Prozesse und strengere 128 MiB temporär. Reale Durchsetzung ist nicht geprüft. |
| 45 Sekunden Parserlaufzeit | Capture-Broker/Client implementiert und mit Fehlerpfaden geprüft; reale Containerlast offen. |
| 40 MiB Eingaben / 15 MiB Ausgabe | Capture-Jobdienst/Parser und Kontor-Merger begrenzen; alte engere Uploadgrenzen bleiben. |
| Rückfallpolling spätestens 30 Sekunden | V1 bleibt verfügbar; technischer V2-Host pollt und erneuert zeitabhängige Snapshots spätestens alle 30 Sekunden. Reale Restore-/Zielsystemabnahme offen. |
| Reconnect höchstens 30 Sekunden | V2-Host auf 30 Sekunden begrenzt; Offline-/Generations-/Connectionepoch-Gegenproben lokal bestanden. Produktives V2-Gate bleibt geschlossen. |
| Delta-Historie 24 Stunden / Clientpuffer 1.000 | Für Open-Tabs-V2 implementiert und mit 1003 echten Fachcommits sowie 1001er-/Zeitgrenzentests geprüft. Aktivierung bis zum echten Restoreabschluss gesperrt. |
| DDL-Lock höchstens eine Sekunde | PDF-Migrationen und explizite Ops-/Domain-/App-Skriptpfade setzen eine Sekunde. Drei echte PostgreSQL-Sperrpfade prüfen Abbruch und Retry; kein vollständiger Nachweis beliebiger externer Prisma-/App-SQL. |
| Backfill höchstens 1.000 Zeilen und eine Sekunde pro Transaktion | Finance-Anti-Join-Port begrenzt auf 1.000 Zeilen sowie explizite Lock-/Statementbudgets; SQL-Abnahme 12/12 einschließlich drei Zeitzonen und Re-Prisma-Push/Ledger-Skip; Runtimefall mit 1.005 Nachrichten bestanden. PDF-Reparatur ist mit 100er-Seiten enger. Kein vollständiger Beleg aller übrigen Backfills. |

## Reine Betriebsabnahme und erforderliche Zugänge

Diese Punkte schließen die oben benannten Codelücken nicht. Sie kommen nach
den jeweiligen implementierten und lokal geprüften Schritten hinzu:

- Echte Parser-Container mit abgeschaltetem Netzwerk, beschränktem Dateizugriff,
  Speicher-/CPU-/Prozess-/Zeitüberschreitungen und Core-Weiterbetrieb prüfen.
  Erforderlich ist ein geeignetes Linux-/Container-Testsystem; im vorliegenden
  Executor sind Loopback-TCP-Verbindungen möglich, Unix-Socket-Bindungen und
  `bwrap` (`NETLINK_ROUTE`) scheitern mit `EPERM`. Eine reale Linux-/Container-
  Gesamtabnahme liegt nicht vor. Kein ungeschützter TCP-/Parser-Rückfall als Ersatz.
- Tatsächlichen Caddy-/Core-/Control-Plane-/Agent-Verbund einschließlich
  privater API und ausgehendem WSS-Kanal prüfen. Serververwaltung enthält
  `deployment/caddy.ts`, getrennte `control-plane`-/`agent`-Quellen und
  `tests/caddy.test.mjs`, `connection.test.mjs`. Diese belegen noch keinen
  Kassenbetrieb bei abgeschalteter Control Plane auf dem gemeinsamen Host und
  mit dessen Datenbankabhängigkeiten. Hierfür sind die Zielkonfiguration und
  ein freigegebener Testzugang zu diesem Verbund erforderlich.
- Reale maximale PDF-/OCR-Last und Redis-/Worker-Neustart unter den gewählten
  Produktionsgrenzen durchführen. Nur synthetische Transporttests genügen
  nicht; vorhandene echte PostgreSQL-/Redis-Tests bleiben zusätzliche Belege.
- Backup, Restore, Generationswechsel und kompatiblen Image-Rollback mit einem
  freigegebenen repräsentativen Testbestand prüfen. Keine Produktionsdaten aus
  einem nicht autorisierten Zugang entnehmen.
- Erst für eine Veröffentlichung: vorhandenes Signierprofil, Registryrechte
  und genaue App-/Core-/SDK-Versionen verwenden. Die SDK-Konfiguration nennt
  bereits GitHub Packages; Erreichbarkeit/Berechtigung und Veröffentlichung
  sind gesondert nachzuweisen. Keine neuen Ersatzschlüssel erzeugen.

## Abschlusspunkt und Releasegates

„Bauplan fertig“ ist erst zulässig, wenn **alle** folgenden Punkte belegt sind:

1. Jeder Abschnitt dieser Matrix hat einen klaren umgesetzten Umfang; offene
   Codepunkte sind geschlossen, nicht zu bloßen Betriebsfragen umbenannt.
2. Das aktuelle Migrationsregister nennt pro Domäne Verbraucher, Status,
   Restadapter, Testfälle und nächsten Schritt. Nach der letzten bestätigten
   Migration sind Dispatcher, Hüllen und Fassade aus dem Fachlaufzeitpfad
   entfernt; App-Lebenszyklus und Berechtigungen bleiben erhalten.
3. Unterstützte alte/neue API-, App- und SDK-Kombinationen bestehen gemeinsam;
   vorhandene Frontend-Abläufe einschließlich laufender Eingaben bleiben gleich.
4. Alle Pflichtfälle aus §12 bestehen, einschließlich ungeordneter Realtime-
   Events, Restore, Fremdcodegrenzen, Finanzlangzeitausfall, spätem Cleanup-
   Fehler, Redisverlust, Crash vor/nach Commit und Control-Plane-Abschaltung.
5. Historische Prüfer sind nachvollziehbar repariert beziehungsweise mit der
   tatsächlich benötigten Git-Historie lauffähig. Im aktuellen Stand scheitern
   `verify:baseline` und `sync:check` an fehlenden historischen Commits.
   `verify:port` ist auf die tatsächlich aktuelle, konsistente SemVer/API-Version
   und individuell geprüfte native Ablösungen angepasst. Alle 451 ursprünglichen
   Backendquellen und 1.237 nötigen Ressourcen werden weiterhin geprüft;
   zwei negative Delivery-Prüfungen belegen fehlende Ersatznachweise und fehlende
   normale Ressourcen. Ein fehlschlagender Lauf überschreibt kein fertiges
   Manifest. Ein Erfolg darf nicht durch fingierte Commitnachweise entstehen.
6. Gesamtbuild, Typprüfung, Integritäts-/Kompatibilitäts- und erforderliche
   Funktions-/Betriebsprüfungen beziehen sich auf den exakt festgehaltenen
   Quell-/Paketstand. Bekannte Skips/Fehler sind benannt; kein uneingeschränkt
   grüner Gesamtcheck wird aus Teilprüfungen abgeleitet.
7. Sicherung/Wiederherstellung, Rollback, neue Migrationen und Ressourcenlimits
   sind für die konkrete Auslieferung nachgewiesen. Ein Quellcodecheckpoint
   ist kein signiertes Installationspaket.
8. Vor jeder Veröffentlichung werden konkreter Stand und Umfang mit Mario
   besprochen und ausdrücklich freigegeben. Lokale Commits, Testsignaturen und
   gespeicherte Arbeitsstände sind keine solche Freigabe. Dieses Dokument
   autorisiert weder Push, Release, Installation noch Änderungen am Linux-System.


## Zusätzlich gefundene Spiegelungsregression

Der volle Browserlauf bewies einen bisherigen unabhängigen Reserve-Schreiber
beim Branding-GET: `SystemSetting` und `AuditLog` erzeugten eigene Reservepakete
und blockierten danach unter anderem Sitzungsübertragung. Die Korrektur nutzt
nur das gemeinsame Core-Journal, liest die Reserve ausschließlich und bewahrt
Revision-/JSON-/Routingprüfung und den bestehenden 503-Fehlervertrag. Eine echte
Zwei-Datenbank-Regression prüft gleiche Audit-IDs und ein leeres Reservejournal.
Bestehende Divergenzen werden nicht automatisch beseitigt. Dies ist ein konkreter
Fehlerfix, keine vollständige native Migration der Brandingdomäne.

## Schlussgrenzen dieser Fortsetzung

Die Originalreferenz mit 1.727 Dateien ist vollständig über Bytes/Hashes geprüft
und unverändert. `verify:baseline` und `sync:check` scheitern weiterhin mit Exit1
an fehlenden historischen Gitobjekten; keine Herkunftslücke wurde umgangen.
Beim früheren Kontakte-/V2-Checkpoint endete der erste parallele Typaudit mit
OOM137; dessen anschließender alleiniger Lauf bestand mit `fullyTyped=false`.
Seine Werte sind historisch, keine neuen Schlusszahlen. Der isolierte aktuelle
Typaudit vom 25.12.2026 besteht mit 570 expliziten `any`, vollständiger TS-
Quellabdeckung und null Backenddiagnosen; `fullyTyped=false` bleibt bestehen.
Ein grüner Typcheck ist keine vollständige Typisierung.

Generische externe Add-on-OS-Isolation, übrige native Fachmigration, echter
Restoreabschluss, Linux-/Control-Plane-Abnahme und historische fremde Bridge-
Datenkonvertierung bleiben konkrete Restarbeiten. Es wurde weder installiert
noch veröffentlicht und keine Produktions-/Releasefreigabe erteilt.
Die lokal abgenommene Notlauf-Verwaltung schließt insbesondere keinen
Datenbankrestore- oder Docker-Programmrollback-Nachweis. Die bestandenen
lokalen Integrationsprüfungen öffnen diese Betriebsgrenzen nicht.

## Nachfolgender Restorebaustein am 25.12.2026

Die Aussagen zum fehlenden Datenbankrestore weiter oben gehören zum
abgeschlossenen Notlaufcheckpoint `84d1b4a`. Der anschließende Entwicklungsstand
ergänzt vollständige physische Datenbankkohorten einschließlich getrenntem
lokalem Core, Safetybackup unter Hardfence, owning App-/Sessionabschluss,
geprüfter Dateiwiederherstellung und externer Wiederanlaufsteuerung. Der
bestehende Restore-HTTPpfad kann nach vorhandener Adminauthentifizierung im
Notlauf den getrennten Wartungsempfänger beauftragen. Normale Fachschreibwege
bleiben gesperrt.

Die synchrone manuelle Sicherungs-API und das Frontend behalten ihre bisherigen
Antworten und Dateien; eine vollständige Kohortenaufnahme mit Corestopp gehört
zum unabhängigen Hostwartungs-/Cutoverpfad. Laufende Supervisorlocks,
Controllerzustände und Programmslots werden nicht aus Backups überschrieben.

Aktueller Detailvertrag:
`../verification/DATABASE-RESTORE-20261225.md`; gemeinsame Ergebnisse:
`../verification/database-restore-20261225/result.json`. Reale
Dockerdaemon-/Windows-/Linux-Abnahme, allgemeine externe Add-on-Isolation,
restliche native Fachmigration und Produktionsfreigabe sind dadurch weiterhin
nicht erledigt. Die vorhandene Update-Migrationsphase ist keine allgemeine
Writer-Fence gegen fremde gleichzeitig aktive Datenbankzugänge.

## Nachfolgende native NFC-/Presence-Migration, 25.12.2026

Nach der Restorefortsetzung folgen elf native Fachoperationen: drei für die
NFC-Verwaltung, sechs für Presence-Verwaltung und zwei für die öffentliche
Presence-Bridge. Die Controller verwenden dieselben vorhandenen
Domänendienstinstanzen. Gemeinsame Zod-Verträge, OpenAPI und SDK bleiben
additiv; Frontend und bestehende Schnittstellen werden erhalten.

Die konkrete Listener-/Alias-/Rechtematrix und die Abnahmegrenzen stehen in
[Native NFC- und Presence-Verwaltung](native-nfc-presence.md). Der Pluralalias
bleibt Local/Emergency vorbehalten, der verschachtelte Alias behält seine
zusätzliche Administratorgrenze. Im Notlauf bleiben diese Fach-POSTs mit 405
gesperrt; die öffentliche Bridge ist allein auf Platform registriert.

Das aktuelle Inventar führt 515 aktive TS-Quellen, 336 verbleibende
Adapterdeklarationen in 56 Dateien und 70 native Deklarationen einschließlich
Controller-Dekoratoren. Diese statischen Deklarationen zählen keine
expandierten Endpunkte und ersetzen keine vollständige native Fachmigration.
Die älteren Prüfzahlen bleiben ihren Checkpoints zugeordnet; neue gemeinsame
Ergebnisse gehören zum gesonderten finalen Nachweis. Vollständige
Fachmigration, externe OS-Isolation und reale OS-/Zielsystemabnahme bleiben
offen. Eine Release- oder Produktionsfreigabe folgt daraus nicht.

## Nachfolgende Add-on-Isolation, 25.12.2026

Die zuvor offene generische externe Prozessgrenze ist jetzt im begrenzten
V1-Umfang implementiert: vollständiger Herkunftsnachweis vor Ausführung,
verifizierte private Paketkopie, Linux-x64-Namespaces und Seccomp,
Datei-/Netzwerk-/Ressourcengrenzen, begrenztes JSON-IPC und bestätigter
Prozessabschluss. Externe Pakete erhalten ausschließlich deklarierte
HTTP-Operationen; Datenbank-, Provider- und sonstige Brokerfähigkeiten
bleiben geschlossen. Fehlende OS-Grenzen führen zur Startverweigerung.

Freigegebene First-Party-Pakete bleiben im Coreprozess. Ihr Backend,
Datenbankclient einschließlich nativer Bibliothek und Frontend stammen
ebenfalls aus einer vollständig verifizierten privaten Kopie. Damit kann
ein später ersetztes Original nicht zwischen Prüfung und DB-/Entryimport
ausgeführt werden. Die bestehende Ausnahme für gehashte statische
First-Party-Dateien nach Deaktivierung bleibt aus der geprüften Kopie
erhalten. Frontendquellen und bestehende Fachschnittstellen bleiben erhalten.

Der konkrete Vertrag einschließlich Grenzen steht in
[Add-on-Isolation](addon-isolation.md), der gemeinsame Schlussnachweis unter
`../verification/addon-isolation-20261225/`. Build und Workspace-Typprüfung
sowie die echte Linux-Abnahme mit 13 Fällen und 44 neue HTTP-Abnahmen
bestehen. Die gemeinsame Integration besteht zusätzlich mit 71
Backendregressionen, 284 bisherigen HTTP-/Browser-Schritten, 65 Rechtechecks
und 14 Notlaufprüfungen. Abschließende Unit-/Frontendzahlen stehen im
zugehörigen `result.json`.

Das aktuelle Inventar zählt 527 aktive TS-Quellen; 336 Adapterdeklarationen
in 56 Dateien und 70 native Deklarationen bleiben unverändert. Die übrige
native Fachmigration ist weiterhin offen. Der neue Baustein belegt keine
Parser-/OCR-Brokerfreigabe und keine Unterstützung beliebiger Legacy-Add-ons.
Das bestehende Dockerimage besitzt noch keine abgenommene Namespace-/LSM-
Konfiguration und installiert die benötigten Sandboxwerkzeuge nicht explizit.
Die reale Docker-/Windows-/Linux-Serverabnahme und konkrete Paketkombinationen
bleiben offen. Keine Installation, Produktionssignatur oder Veröffentlichung.
