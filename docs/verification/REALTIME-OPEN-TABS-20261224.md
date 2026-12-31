# Stüberl: dauerhafter Zustand offener Bierdeckel

Stand 24.12.2026. Nur `stueberl.bar.open-tabs` erhält `bonni.bar-open-tabs/v2`. Die gesamte gemischte Analyse wird nicht künstlich versioniert. Mitglieder, Settings und Hub behalten ihre bisherigen Verträge; sichtbare Ansichten und Draftfelder bleiben unverändert.

## Herkunft

Arbeitskopie `realtime-work/StueberlApp`: Originalrepository `Bonni-Community/StueberlApp`, Branch `implementation/x-bar-realtime`, Commit `8853b0021e320a3c69acc876f116ab844e3c34fc`, Tree `a8a76ee486efdf616642781f380291e3be8429d9`. Alle 1259 Originalblobs sind byteweise geprüft. Der lokale synthetische Importcommit `39814f7aefcb4ce6b2fd5a3f1b3024bac08a79bb` hat exakt diesen Baum, behauptet aber keine Originalhistorie. Nachweis: `realtime-work/StueberlApp-source-provenance.json`. Alte JS-/TS-Referenzen bleiben unverändert.

## Atomizität und Besitz

`createOpenTabsDatabase` sitzt vor `bindSharedStock`, `bindBonniCorePrisma` und dynamischen Element-/Routenimporten. Auch die einzige zusätzliche raw-client-Verwendung, die Legacy-Appmigration, erhält den Decorator. Kein eigener PrismaClient, keine fremden DBrechte.

Der Barauftrag läuft bereits über `BarOrdersService.create` → `inBarOrderTransaction` → `inBonniCoreTransaction` in einer Serializable-Apptransaktion. Nested Elements joinen diese per ALS. Der Decorator invalidiert sämtliche fachlichen Appmutationen konservativ, einschließlich Nested Writes/Cascades. Einzelfachwrites erhalten ebenfalls eine owning-Apptransaktion. Vor demselben Commit werden Revision, Historieneintrag und Outbox geschrieben; ein Appendfehler rollt Fachwrite und Revision gemeinsam zurück.

Ausgenommen: die drei neuen Realtime-Modelle und die relationslosen technischen `StueberlSharedStockOutbox/State`. Identische Orderreplays dürfen nicht allein durch deren STARTED/CONFIRMED-Journalwechsel neue Fachrevisionen erzeugen. Reads und erfolglose Batchclaims (count 0) erzeugen ebenfalls keine Revision. Produkt-, Event-, Tab-, Assignment- und Sessionänderungen bleiben erfasst. Eine verteilte Hub-/App-/Coretransaktion wird nicht behauptet. Raw SQL und Promise-Array-TX sind an dieser Bindung gesperrt.

Drei neue Appmodelle: `StueberlRealtimeState/Change/OutboxEvent`. Revision: BIGINT, extern Dezimalstring. Neustart erhält streamId/Revision. Neue Zeiten werden explizit mit JS-Date geschrieben. Additiver deklarativer Upgradeplan `20261224-stueberl-open-tabs-v2`: drei Tabellen/fünf Indizes, Gesamtvertrag 252 Tabellen/413 Indizes. `readAppSchemaUpgrade` validiert Source-/Contract-/Descriptorhashes. Descriptor-SHA256: `43d3d9dbae189a4ab88887898898b29e4e6c80d66d0fc66df6dfdba7bfb61c90`. Kein eigener SQL-Upgradepfad, keine produktive Migration.

## Transport, Vertrag und Client

Core erhält ausschließlich aktive App-Providerfunktionen ohne DSN. Loaderaktivierung ist synchron; Dispose widerruft Tickets/Clients und wartet den Dispatcher ab. Der unveränderte `@bonni/outbox`-Dispatcher 0.1.0 übernimmt Lease/Retry/Monitoring; Appstoreoperationen sind tokengefenced. Kein zweiter privater Retrytimer. Alte Transportgenerationen werden nicht als neue Ereignisse ausgesendet.

Native Nest-Routen: POST `/api/realtime/stueberl/v2/ticket`, GET `.../snapshot`, GET `.../delta`; Broker wird injiziert. Verifizierte Core-Session und Barkeeperberechtigung sind erforderlich. Antworten sind no-store, private Providerfehlermessages gelangen nicht in HTTP. Tickets sind origin-/Provider-gebunden und einmalig, höchstens 15 Sekunden verwendbar; ihre absolute Autorisierungslease endet spätestens 30 Sekunden nach Ausstellung oder am früheren Sessionende. Verzögertes Upgrade verlängert diese Frist nicht. Die entsprechende V1-Zeitgrenze ist ohne Wireformatänderung ebenfalls korrigiert. Nach async Generationprüfung wird die Sessiondeadline erneut geprüft.

Snapshotcursor, Apppolicy und offene Tabdaten stammen aus derselben RepeatableRead-Apptransaktion. Die bestehende Core-Mitgliederauswahl bleibt ein vorgelagerter Sichtbarkeitsfilter außerhalb dieser Revision. V1 und V2 verwenden dieselbe Projektionsfunktion; kein Hubbestand wird gelesen. Zeitabhängige Ansichten enthalten generatedAt/validUntil und werden spätestens alle 30 Sekunden erneuert.

Delta liefert persistente geordnete Invalidierungsmetadaten, keine erfundenen Datenpatches. Beobachtete Revision bedeutet nicht angewendete Daten: nur ein konsistenter Snapshot ändert die Datenrevision. Abfragen sind auf 1001 gelesene/1000 ausgegebene Events beschränkt, mit hasMore. Andere streamId, künftige Cursor, Lücken oder fehlende 24h-Historie verlangen Reset. Retention bereinigt in 100er-Portionen; unausgelieferter Transport wird nicht verworfen.

Der Corehost behält Credentials. Clientreihenfolge: abonnieren/puffern, Snapshot, alte Events verwerfen, geordnete Delta-/Snapshotkorrektur. Puffer maximal 1000 Events, Reconnect maximal 30 Sekunden, Poll alle 30 Sekunden. Offline-/Generationswechsel verwerfen alte Requests. Die App übernimmt nur openBierdeckelByMember und nur im Ruhezustand. Jeder Busy→Idle-Wechsel fordert einen frischen Nonce-Snapshot; ein vor dem eigenen Commit gepufferter Stand kann ihn nicht ersetzen. Spätere unversionierte V1-Antworten überschreiben keinen übernommenen V2-Tabbereich. Korb, Mitgliedsauswahl, Eingaben, Geräte- und Zahlungsdialogzustand werden nicht zurückgesetzt.

## Geschlossenes Aktivierungsgate

**V2 ist produktiv nicht freigegeben:** Die echte Appregistrierung liefert ausdrücklich `generationReady=false`. Backup-Restore, Candidate-Clone, Update-Cutover und Spiegelwiederherstellung haben noch keinen gemeinsamen nachgewiesenen App-Restoreabschlussport. Ein normaler Start ist kein Restorebeleg und rotiert daher keine Generation.

`rotateGeneration(expectedStreamId)` ist eine explizite atomare Appoperation mit Vergleichsfence. Der echte Wiederaufnahmeprozess muss bei stillgelegten Appwritern nach erfolgreichem Restore und vor V2-Freigabe genau diese Generationsrotation und kanonische Bindung belegen. Ein gewöhnlicher aktueller Mirrorabgleich darf die Generation nicht künstlich wechseln. Bis zur Schließung dieses Betriebs-/Aktivierungswegs antwortet V2 mit REALTIME_RESTORE_GENERATION_UNCONFIRMED; V1 und die Stüberl-App bleiben verfügbar. Kein Env-/Neustart-Bypass.

## Gezielte Gegenproben

- Core: `node --test tests/bar-realtime-provider.test.ts tests/bar-open-tabs-state.test.ts tests/bar-open-tabs-transport.test.ts`: eigener direkter Vorlauf 11/11, Exit 0. Der finale Stand umfasst 15 Fälle; der vollständige finale Core-Build, Typcheck und Unitlauf sind laut Root grün. Echte Loopback-Websockets und Dist: Besitzer/Grant/Stage/Dispose/Restoregate; absolute V1/V2-Ticketlease; Generationprüfung über Sessionende vor Upgrade/Ticketerzeugung/Response; Reihenfolge/Duplikate, alter Snapshot, Offline, 1001 Events, Historienreset. Der zusätzliche Reconnectgegenfall zeigte zunächst 3 statt 2 Verbindungen durch ein altes onclose; Connectionepoch korrigiert dies und die Gegenprobe ist grün.
- App: `node --import tsx --test tests/open-tabs-realtime.test.ts`: 11/11, Exit 0. Nested-/Singlewrite-Commit und gemeinsamer Rollback; Read-only-Replay; BigInt über Number.MAX_SAFE_INTEGER; Neustart/gefencete Rotation; Raw-SQL-/Array-TX-Sperre; konsistenter Snapshot; 24h/Lücke/1001-Delta; Nonce und unveränderte Draftdaten; eigener BackgroundOrderSync-Commit im bereits unverändert idle bleibenden Zustand fordert ebenfalls einen frischen Nonce.

Der finale vollständige Stüberl-Lauf nach allen Origin-/Brokerergänzungen ist grün; die unabhängige PostgreSQL-Abnahme ist ebenfalls grün. Der vollständige finale Core-Build, Typcheck und Unitlauf wurden von Root als grün bestätigt. Das behauptet keine V2-Betriebsaktivierung.

Der erste unabhängige echte App-Installerlauf deckte eine neue Katalogformatabweichung bei PRIMARY KEY (id/scope) auf. Der Contract verwendet jetzt exakt das PostgreSQL-Katalogformat ohne unnötige Quotes; SQL-CREATE, Schema und Installerprüfungen bleiben unverändert streng. Source-/Contract-/Descriptorhashes sind erneut konsistent. Der anschließende vollständige PG-Lauf bestand 9/9 Fälle.

Der injizierte core.realtime-Port ergänzt originRequestId(): ausschließlich aktuelle serverseitige Diagnostic-ALS-UUID, vor Aktivierung/nach Dispose oder bei unbekanntem Ursprung null. Der Appdecorator erhält einen optionalen Resolver und schreibt die geprüfte UUID im selben Outboxappendcommit. Ungültige Werte/Resolverfehler bleiben null und blockieren keine Fachbuchung. Header-/Bodywerte werden nicht gelesen. Eine vollständige Workerdiagnose für alle App-/Realtimevorgänge wird damit nicht pauschal behauptet. Zusätzliche Core-Dist-Gegenproben für diesen Port und provider.cursor throw null → sharedEngine RETRY gehören zu den 15 Fällen im finalen Core-Unitstand.

Unabhängige echte Stüberl-PostgreSQL-Abnahme: **9/9, 0 Skips, Exit 0, ca. 16,26 s**, Descriptor 43d3d9d… und finaler Originresolver. Echter voller 252-Tabelleninstaller samt Zweitaufruf; atomare Nested-Fachwrites und erzwungener Append-Triggerrollback ohne Nummerverlust; identischer Replay einschließlich Stocktechnikjournals ohne neue Revision; tatsächliche PostgreSQL-Serializable-Retries; echte loadOpenBierdeckel-Projektion im RepeatableRead unter parallelem Fachcommit; neuer Prozess; 1003 Fachcommits und exakt24h/24h+1ms-Grenzen, begrenzte 1000er-Deltaseite; BIGINT; gefencete echte Rotation und weiterhin geschlossenes Aktivierungsgate; UUID/null/ungültiger/werfender Originresolver. Einziger Produktbefund dieser Runde war das oben korrigierte PK-Katalogformat. Test/Runner: tests/stueberl-realtime.integration.ts und tools/test-stueberl-realtime.ts.

Bei geschlossenem V2-Gate verarbeitet der aktive Broker weiterhin gültige reine Invalidierungsmetadaten und bestätigt sie ohne Broadcast; dauerhafter Fachstate, Revision und Historie bleiben bestehen. Damit wächst im erhaltenen V1-Betrieb keine unbegrenzte PENDING-Transportwarteschlange. Bestehende V2-Clients werden bei Gatefalse widerrufen. Eigentümer, Eventformat, reale streamId und aktuelle Apprevision bleiben geprüft; Zukunftsrevisionen/andere Appbesitzer werden abgewiesen. V2-Ticket/Snapshot/Delta bleiben strikt gesperrt. Die gemeinsamen Finanzkanäle sind davon unberührt. Zugehörige Gegenproben sind Teil des finalen Core-Unitstands (insgesamt 15 eigene Corefälle).

Die unabhängige Lesekontrolle der finalen Brokerkorrekturen fand keinen Blocker: Gatefalse-ACK behält Besitzer/Event/realen Cursor und negative/Zukunftsrevisionprüfungen, widerruft Tickets/Clients und öffnet keinen V2-HTTP-Zugriff. Null/String/undefined im geclaimten Handler werden vor dem gemeinsamen Enginecatch in REALTIME_DELIVERY_FAILED normalisiert; beforeDrain-Fehler passieren vor Claim. Keine Peer-Edits oder zusätzlichen Buildläufe.

## Finaler vollständiger Stüberl-Lauf

Alle Befehle liefen im unveränderten finalen Appquellstand mit eigenen App-node_modules. Die offiziellen Core-Enginedateien wurden ausschließlich als PRISMA_QUERY_ENGINE_LIBRARY/PRISMA_SCHEMA_ENGINE_BINARY gelesen; PRISMA_GENERATE_SKIP_AUTOINSTALL=1. Build und Typecheck generierten Prisma 6.19.3 belegbar nur unter realtime-work/StueberlApp/node_modules.

| Prüfung | Ergebnis | Dauer | Rohlog unter /workspace/scratch/94428a54939a/ |
|---|---|---|---|
| npm run build | Exit 0 | 30,69 s | completion-stueberl-final-build.log |
| npm run typecheck | Exit 0 | 23,69 s | completion-stueberl-final-typecheck.log |
| npm test | 49/49, 0 Skips; Runtime-/Architekturcheck grün | 2,16 s | completion-stueberl-final-test.log |
| npm run test:frontend | gesamte 50-Schritte-Kette grün; 82 ausgewiesene Node-Testfälle aus 10 Runnergruppen, 0 Skips | 68,06 s | completion-stueberl-final-frontend.log |
| npm run test:desktop | 31/31, 0 Skips | 2,85 s | completion-stueberl-final-desktop.log |

Ergebnismanifest: /workspace/scratch/94428a54939a/completion-stueberl-final-results.json. Keine Produktänderungen während dieser Abnahme; Stand eingefroren.
