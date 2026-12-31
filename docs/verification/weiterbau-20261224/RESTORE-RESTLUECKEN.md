# Restore: verbleibende Voraussetzungen der Realtime-Freigabe

Readonly-Prüfung am 24.12.2026 auf Core `80aa9f4`, Stüberl `0e7f1e5`, Kontor `a7e781d`. Keine Produktänderungen, Builds, Migrationen oder Testläufe im Rahmen dieser Prüfung.

Die produktive Stüberl-Registrierung hält `generationReady=false` ausdrücklich geschlossen. Ein vollständiger Restore-Completion-Port ist noch nicht durch einen einzelnen kleinen Hook abgesichert. Ein normaler Start, eine freie Portprobe oder eine isolierte Candidate-Kopie sind kein Restorebeleg.

| Tatsächlicher Pfad | Vorhandene Grenze | Verbleibende Aussagegrenze |
|---|---|---|
| `apps/backend/src/system/update-runner/update-runner.mjs:1276` | Persistenter Transaktionszaun; Proxy, Active, Emergency und verwaltete Helfer werden gestoppt und auf laufende Container geprüft. | Belegt verwaltete Services, nicht beliebige externe Datenbankteilnehmer oder isolierte Appworker. |
| Dieselbe Datei, Zeile 1324; `scripts/backup/update-cutover-snapshot-lib.mjs:326` | Restore erfolgt unter geschlossenem Zaun. DB, Storage und Run-System werden wiederhergestellt und geprüft; separater Abschlussbeleg. Backendstart folgt erst in `update-runner.mjs:1690`. | Der Helfer restauriert eine `DATABASE_URL`; Appdomain-Zuordnung und Generationsabschluss fehlen. |
| `scripts/backup/restore-pending.mjs:139` | Im Docker-Backend vor `npm run start` ausgeführt (`docker-compose.runtime.yml:231`); Fehler verhindern dessen Start. | Separate Domainbackups werden an Zeile 160 ausdrücklich verweigert. Der lokale Supervisor startet das Backend direkt und durchläuft diesen Helfer nicht. |
| `src/system/routes/control-api/backup/backup.service.ts:552` | Validierung, Erasure-Sperre und Sicherheitsbackup vor vorgemerkt kontrolliertem Neustart. | Separate Domainbackups werden an Zeile 561 verweigert; kein gemeinsamer Multi-DB-Restoreabschluss. |
| `scripts/setup/local-source-update-supervisor.mjs:2436` | Zugeordneter Childprozess, Shutdown-Complete und tatsächlicher Exit; Finanzupgrade prüft Stillstand erneut an Zeile 3198. | Bisher Core-Finanzschema-spezifisch. Reine Programmpromotion an Zeile 3328 setzt keine Fachdaten zurück und darf keine Generation rotieren. |
| `src/system/routes/config/database-full-sync.service.ts:171` | Persistenter Snapshotlock, Routing-Wartungsmodus, Mirrorjobs abwarten, Zielclients trennen, Dump/Restore. | Keine vollständige Prozess-/Sperre aller App-Schreiber; verwendet Core-DB-URLs. Ein Canonical→Reserve-Abgleich ist nicht automatisch ein kanonischer Datenrücksprung. |
| `scripts/runcontainer/candidate-data-clone.mjs:1020` | Standard ausdrücklich `writesStopped:false`, online geprüfte isolierte Testkopie. | Kein produktiver Freigabe- oder globaler Schreibstoppbeleg. |

## Konkrete offene Voraussetzungen

1. **Besitzende DB und Reserve eindeutig zuordnen.** `src/core/database/data-domain-routing.ts:172` erlaubt eigene normal/redundant-Verbindungen für Stüberl. Ein Core-DB-Dump deckt diese nicht automatisch ab. Der Freigabebeleg muss die tatsächlich restaurierten Ziele erfassen; Core erhält dadurch keine zusätzlichen App-Laufzeitrechte.
2. **Writer- und Mirrorgrenze gemeinsam beweisen.** `database-routing.ts:341` sperrt neue geroutete Writes bei Wartung; bereits begonnene Arbeit und externe Teilnehmer werden dadurch nicht vollständig gestoppt. `mirror-journal.ts:192` repliziert tatsächliche Zeilenbilder und verwendet Appschema-bezogene Advisory-Locks. Vor Rücksprung müssen alte Pakete/Teilnehmer berücksichtigt werden; ein aktueller Reserveabgleich erhält streamId und Revision.
3. **Idempotente Rotation samt crashfestem Abschluss.** App `open-tabs-database.ts:102` rotiert aktuell mittels erwarteter alter streamId und zufällig erzeugter neuer UUID im Appcommit. Nach erfolgreichem DBcommit und verlorenem äußerem Abschlussbeleg ist der Wiederholungsversuch nicht eindeutig derselben Restoreoperation zuordenbar. Benötigt wird eine stabile Restoreoperationsidentität, atomar mit der Rotation gespeichert beziehungsweise eindeutig vorgeplant und wiedererkennbar.
4. **Beleg außerhalb zurückgespielter Daten.** `src/system/update-runner/snapshot-verifier.mjs:123` kennt ausschließlich Snapshot, Restoreversuch, Manifesthash und Zeit. Appscope, tatsächliche DBbindung und neue streamId fehlen. Ein alter mitrestaurierter Betriebszustand darf keine neue Freigabe vortäuschen.
5. **Rotation vor tatsächlichen Appwritern.** Stüberl `registerFeatureModule.ts:60` bindet die eigene DB; ab Zeile 62 startet Stock-Recovery, später Migrationen und Wartungstimer. Providerregistrierung folgt erst an Zeile 175. Der echte Completionanschluss muss vor diesen Writern und vor V2-Freigabe liegen; ein später reaktivierter Runtimeprovider genügt allein nicht.
6. **Andere Restorewege übernehmen oder gesperrt halten.** Pending-Restore, HTTP-Vollabgleich, Cutover-Rollback und Candidate-Kopie haben unterschiedliche Semantik. Eine Freigabe für einen Pfad darf nicht stillschweigend die übrigen zulassen. `install-ready-update-package.mjs:459` prüft nur freie Ports und ist allein kein Prozess-/DBwritersperrbeleg.

## Prüfbares nächstes Delta

Am vorhandenen verwalteten Docker-Rollback kann ein dauerhafter, DB-gebundener Restore-Operationsvertrag angeschlossen werden: Intent vor Datenersatz, stabile Operation, idempotente Rotation im besitzenden Appschema, verifizierter Abschluss vor Runtimefreigabe. Der Umfang muss vorher explizit festlegen, welche App-/Reserve-DBs und welche Writer unter diesem Zaun unterstützt sind. Noch nicht erfasste Profile bleiben geschlossen.

Pflichtgegenproben dafür: Crash vor und nach Appcommit beziehungsweise äußerem Beleg, wiederholte identische Operation ohne zweite Rotation, falsches DBziel/alte Receipt, separate Reserve, unbekannter Writer, unveränderter normaler Neustart sowie aktueller Mirrorabgleich ohne Generationswechsel. Ein Startup- oder Env-Bypass wird weder vorgeschlagen noch implementiert.
