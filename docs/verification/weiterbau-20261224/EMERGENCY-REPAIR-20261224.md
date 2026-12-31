# Notlauf: begrenzte Verwaltungs- und Reparaturpfade

Stand: 24.12.2026. Diese Vertikale erhält die bestehenden HTTP-Pfade und das sichtbare Frontend. Sie erweitert ausschließlich den separaten Emergency-Listener. Sie ist keine allgemeine Freigabe von Fachschreibzugriffen und kein vollständiger Datenbank-Restore.

## Freigegebener Umfang

`createRedundantSystemApp` betritt vor `currentUserMiddleware` und dem Notlauf-Guard den privaten serverseitigen `runWithEmergencyAdministration`-Kontext. Header, Query, Body und normale Local-/Platform-Listener erzeugen diesen Kontext nicht. Die Authentifizierungs- und Rollenimplementierung wird separat geprüft; die hier freigegebenen Reparaturaktionen durchlaufen nochmals die vorhandenen `requireAuth`- und `SYSTEM_ADMIN`-Prüfungen.

| Methode | Bestehender Pfad | Wirkung im Notlauf |
| --- | --- | --- |
| POST | `/api/auth/login`, `/api/identity/auth/login` | Neue administrative Anmeldung über den separaten Notlauf-Authentifizierungspfad |
| POST | beide Auth-Basen + `/login/2fa`, `/logout`, `/heartbeat` | Bestehende MFA-/Sitzungsschritte; keine neuen Aliasnamen |
| GET/HEAD | beide Auth-Basen + `/status`, `/me`, `/shell` | Bestehende Auth-Leseverträge |
| GET/HEAD | bestehende lesende Verwaltungs-, Status- und Assetpfade | Erhalten; die unten beschriebenen früheren Schreibeffekte sind im Notlauf abgeschaltet |
| POST | `/api/system/diagnostics/test` | Fester technischer Diagnoseeintrag |
| POST | `/api/system/system/database/ping` | Zeitlich begrenzte PostgreSQL-Erreichbarkeitsprüfung mit Schema-SELECT und `SELECT 1`; kein Routingwechsel und keine Replayfreigabe |
| POST | `/api/system/backup/:id/validate` | Prüfung eines bestehenden Sicherungsbelegs; kein Restoreauftrag |
| POST | `/api/system/update-center/deployment-lifecycle/rollback` | Ausschließlich bestehender beleggebundener Local-Source-Programmrollback bei tatsächlich verfügbarem Empfänger |

Die bereits verschachtelten System-Aliaspfade werden für dieselben vier Reparaturaktionen ausdrücklich einzeln berücksichtigt. `OPTIONS` erhält die bestehende CORS-Behandlung. Die Methode wird nicht durch einen Header oder Body überschrieben. Groß-/Kleinschreibung und ein abschließender Slash bleiben wie im Router verträglich; kodierte oder doppelte Pfade erzeugen keine zusätzliche Schreibfreigabe.

Alle übrigen POST/PUT/PATCH/DELETE-Aktionen bleiben `405 EMERGENCY_BACKEND_READ_ONLY`: unter anderem Fachbuchungen, Modul-Lifecycle-/Maintenanceaktionen, Identitätsverwaltung, Datenbankziele und Routing schreiben, Full-Sync, JSON-Replay, `notlauf/end`, Updateinstallation, Hold-Finalisierung, frei beschreibbare Backup-Dateien und `backup/:id/restore`. Auth-Refresh und `POST /shell` bleiben ebenfalls gesperrt.

## Statusabfragen ohne versteckte Wiederaufnahme

* `getSystemDatabaseTargets` liest gespeicherte Zielkonfigurationen und den gegenwärtigen Routingstatus, ruft im privaten Notlaufkontext weder `configureDatabaseRouting` noch `markJsonEmergencyDatabaseRecovered` auf.
* `pingSystemDatabase` beendet seinen Client weiterhin in `finally`; ein erfolgreicher Notlauf-Ping markiert keine wartenden Fachänderungen als wiederherstellbar.
* `getLocalSourceDeploymentLifecycle` liest und prüft im Notlauf nur den vorhandenen Beleg, Active-Bezug und geschützten Rückfallpaketbezug. Er ruft weder die automatische 14-Tage-Finalisierung noch die Rollback-Intent-Rekonstruktion auf. Damit bleiben auch Update-Center- und Monitoring-Abfragen in dieser Hinsicht lesend.
* Die ergänzende zentrale Prisma-Notlaufgrenze gehört zur parallelen Core-Änderung: Ein Status-/Readiness-Read darf keine Mirrorzustellung oder automatische JSON-Recovery-Schreibwirkung auslösen; die allgemeine Fachschreibfassade bleibt geschlossen.

## Bestehender Local-Source-Programmrollback

Die HTTP-Annahme bleibt beim bestehenden `{holdId,generation}`-Vertrag. `assertEmergencyRollbackRuntime` akzeptiert ausschließlich den vorhandenen lokalen Source-Supervisor:

1. Frischer bestehender Heartbeat mit Instanzbindung und strengem `http://127.0.0.1:PORT`-Monitorursprung.
2. Tatsächlicher, zeitlich begrenzter `/health`-Aufruf ohne Redirect. Die Antwort muss das bestehende Monitorprotokoll, Rolle und Zustand sowie die tatsächliche `supervisorInstanceId` ausweisen. Die Antwort ist auf 4096 Byte begrenzt. Danach wird der Heartbeat erneut gelesen.
3. Vorhandene reale Control-/State-/Update-Inbox-Verzeichnisse und ein beschreibbarer bestehender Vorfahr des festen Backupziels. Symlinkumleitungen und fehlende Hostverzeichnisse erzeugen keine Ersatz-Inbox. Ein kurzlebiger exklusiver Schreib-/Sync-Probeeintrag wird wieder entfernt.
4. Prüfung der bisherigen Hold-ID/Generation, Lifecycle-Sperre, Active-Beleg, des geschützten Pakets und der bestehenden SafetyBackup-/Validierungsregeln. Der Notlauf finalisiert einen inzwischen abgelaufenen Hold auch im Fehlerpfad nicht automatisch.
5. Die bisherige Staging-/CAS-/Rollback-Intent-Logik erzeugt das unveränderte Local-Source-Updatepaket und dessen bestehenden Queueauftrag. Supervisorinstanz und Monitorursprung werden vor den entscheidenden Übergaben erneut geprüft und bis zur Queueauswahl gebunden. Ein Wechsel führt zu `409`, Nichtverfügbarkeit zu `503`.

Die additive `supervisorInstanceId` in der bestehenden Monitor-Healthantwort ist kein neuer Befehls-/IPC-Kanal. Die Ausführung erfolgt weiter durch den vorhandenen Supervisor mit seinen bisherigen Stop-/Fencing-/Installationsschritten. Der HTTP-Adapter führt selbst weder `pg_restore` aus noch öffnet er normale Apps/Buchungen. Vorbereitung und tatsächlicher Writerstopp sind unterschiedliche Nachweise; ein angenommener Programmrollback behauptet keinen bereits abgeschlossenen Datenrestore.

Das Docker-Notlaufabbild besitzt weiterhin read-only Produkt-/Storage-/Runner-Outbox-Mounts und keinen neuen RW-Produktionsroot oder funktionslosen Runner-Inbox-Ersatz. Der hier unterstützte Local-Source-Empfänger ist dort nicht vorhanden; der Adapter antwortet geschlossen mit `503`.

## Abnahme und Grenzen

* `tests/emergency-administration-guard.test.ts`: genaue Auth-/Methoden-/Reparaturmatrix, negative Fachschreibfälle und Header-Markierungen, erhaltene GET/HEAD-/CORS-Interfaces.
* `tests/fixtures/emergency-repair-runtime.mjs`, aufgerufen durch `tests/emergency-repair-runtime.test.ts`: echter PostgreSQL-Lesebenutzer mit `default_transaction_read_only=on`, gespeichertes abweichendes Datenbankziel und aktive verschlüsselte Fachqueue; echte vorhandene Services, temporäre Dateien, echter Supervisor-Healthhandler über Loopback, bestehende CAS-/Staging-/Queueformate und deren tatsächlicher Consumer-Validator. Enthält Gegenfälle für alten/fremden/gewechselten Empfänger, ungültige/überlange Healthantwort, Symlink, Produktionsmodus, veraltete UI-Generation, SafetyBackupfehler und abgelaufenen Hold.
* Ausschließlich die vorhandene SafetyBackup-Funktion wird im vorbereiteten Rollbackfall kontrolliert ersetzt. Das verfügbare `embedded-postgres`-Paket enthält hier keinen `pg_dump`; der Test behauptet deshalb ausdrücklich keinen echten Datendump-/Restorelauf. Die Produktlogik behält die bestehende zwingende Erstellung und Validierung des SafetyBackups unverändert bei. Fehlt produktiv das Sicherungswerkzeug oder schlägt die Sicherung fehl, wird kein Rollbackauftrag angenommen.
* Nach dem freigegebenen gemeinsamen Backend-Codebuild (Exit 0) liefen die produktiven Dist-Services: Guard **3/3**, Repair-Fixture **8/8**, jeweils Exit 0 und 0 Skips. Die Fixture benötigte etwa 3,22 Sekunden. Rohbelege: `docs/verification/emergency-administration-guard.log` und `docs/verification/emergency-repair-runtime.log`. Der zusätzliche reguläre Unit-Einstieg zusammen mit den Guardfällen ist ebenfalls **4/4**, Exit 0, 0 Skips (etwa 3,85 Sekunden), belegt in `docs/verification/emergency-repair-unit-entry.log`. Sein Kindprozess entfernt ausschließlich Nodes privaten Test-Rekursionsmarker und muss alle acht Fixturefälle tatsächlich ausführen.
* Es wurden keine Produktionsaktionen, Datenbankresets oder Veröffentlichungen ausgeführt. Die Testdatenbank und Testdateien waren ausschließlich frisch angelegte, anschließend entfernte disponierbare Ressourcen.

Die weiterhin fehlende vollständige Restore-/Clone-/Cutover-Grenze (separate Appdatenbanken, alle Writer/Mirror, idempotente Generationrotation und unabhängiger Abschlussbeleg) steht in `RESTORE-RESTLUECKEN.md`. Insbesondere bleibt die langlebige Stüberl-V2-Generationfreigabe ohne diesen echten Abschluss geschlossen.
