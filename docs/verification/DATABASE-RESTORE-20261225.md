# Vollständiger Datenbank-Restore – Entwicklungsstand 25.12.2026

Diese Runde ergänzt den vorherigen Notlaufstand `84d1b4a`. Die Abnahme gilt für die lokal geprüften PostgreSQL-/Hostverträge. Sie ist keine Installation oder Freigabe auf Linux, Windows oder einem echten Dockerdaemon. Die bisherigen Verwaltungsoberflächen, APIpfade und Restoreeingaben bleiben erhalten.

## Ablauf und Wiederanlauf

1. Ein frischer Supervisor beziehungsweise Runner bestätigt die feste private Datenbankkohorte und das tatsächliche Backupverzeichnis. HTTP übermittelt ausschließlich die bestehende Backup-ID und Bestätigung; Wartungszugänge, SQL und Datenbankziele kommen aus dem geschützten Hostprofil.
2. Der Wartungsprozess stoppt die verwalteten Writer und prüft deren tatsächliches Ende. PostgreSQL sperrt anschließend Verbindungen zu allen betroffenen Originaldatenbanken, beendet vorhandene Sessions und verweigert vorbereitete Transaktionen.
3. Vor jeder Wiederherstellung entsteht eine echte vollständige Safetykohorte aus privaten TEMPLATE-Klonen und den zugehörigen Dateiablagen. Ein externes, fsync-gesichertes Journal bindet Backup, Routing, Programm, Profil, Cluster, OIDs und Dateiwurzeln. Es liegt außerhalb der wiederhergestellten Daten.
4. Jeder vollständige Dump wird in eine neue Datenbank geladen. Daten, feste owning Apphooks und unveränderliche Abschlussbelege werden gemeinsam transaktional übernommen. Datenbankbesitzer, ACLs und Objektberechtigungen werden ausdrücklich geprüft und wiederhergestellt.
5. Die bekannten App-/Mirrorkohorten müssen konvergieren. Erst danach werden die Dateiablagen vollständig ersetzt und geprüft. Aktuelle Hostautorität, Routing, Kontrollaufträge, Erasureledger und Backups bleiben erhalten. Explizite Runtime-UID/GID wird auch bei leeren Dateiablagen erzwungen und geprüft.
6. Sämtliche neuen Datenbanknamen werden veröffentlicht, während Zugänge noch geschlossen sind. Erst wenn jeder Cluster den neuen Katalogstand bestätigt, werden die Verbindungen freigegeben. Das ist keine verteilte ACIDtransaktion.
7. Ein verlorenes Commit- oder Freigabe-ACK führt ausschließlich zur Vorwärtsfortsetzung. Der Wiederanlauf importiert keine Dumps und kopiert keine Dateien erneut über inzwischen akzeptierte Änderungen. Ein neuer unabhängiger Restore archiviert den vorherigen abgeschlossenen Vorgang.

Ein bestehender oder beschädigter Auftrag sowie ein unvollständiges Journal sperren Cleanup, JWTreparatur, Seed, Modulstart und normalen Bootstrap. Ein freigegebener Start verlangt echte erneute Datenbank-/Kohortenprüfung und den exakten Hash des separat signaturgeprüften Programminventars. Ein Envschalter kann diese Belege nicht ersetzen. Der alte `restore-pending.mjs` führt keinen eigenständigen In-place-Restore mehr aus.

## Core, Apps und getrennte Autoritäten

Die Owning-Captureverträge aller 15 bekannten Datenbereiche werden geprüft. Der bestehende reale Rowimage-Replayer verarbeitet bekannte V1-Rückstände; unbekannte Specs, widersprüchliche Writer und divergierende Stände sperren die Freigabe. Ohne Reserve bleibt das Journal ausdrücklich beim maßgeblichen Ziel.

Stüberl rotiert seine Realtimegeneration genau einmal anhand eines festen owning SQLhooks. Der unveränderliche Beleg bindet Vorgang, Quellgeneration, Revision, Zielgeneration und tatsächliche Datenbank-OID. Eine Reserve erhält dieselben Zeilenbilder über den bestehenden Replayer. Sie erzeugt keine eigene zweite Generation. Auch ältere V2-Dumps können das bekannte additive Receiptdatenmodell erhalten; die allgemeine V2-Betriebsfreigabe bleibt geschlossen, solange weitere historische Restorepfade nicht nachgewiesen sind.

Core-Server mit Reserve und ein eigener lokaler Core sind getrennte Autoritäten. Ein Serverbackup wird nicht stillschweigend über die unabhängige lokale Autorität gespiegelt. Alte Sessions und offene LOGIN-Challenges werden je maßgeblicher Autorität invalidiert; Kennwörter, Rollen, MFAkonfiguration und andere Challenges bleiben erhalten. Neue Anmeldung ist nach erfolgreichem Abschluss wieder möglich.

## Betriebsvoraussetzungen und Grenzen

Das private Wartungsprofil muss die tatsächlichen normalen, lokalen und redundanten Datenbankrouten vollständig abdecken. Es darf nicht innerhalb einer Capture-/Backupwurzel liegen; Dateiidentitätsprüfungen verhindern auch spätere Hardlinkkopien privater Zugangsdaten. Pro Cluster sind höchstens 64 physische Datenbanken, insgesamt 128 zulässig. Vollständige Topologien müssen tatsächliche Dumps für alle Ziele enthalten. Ein Legacy-Maindump genügt nur bei genau einem physischen Ziel.

Die vorhandene synchrone manuelle Sicherungs-API behält ihre Antwortsemantik. Eine neue vollständige Kohortenaufnahme mit Corestopp gehört zum unabhängigen Hostwartungs-/Cutoverpfad und zum zwingenden Safetyunterbau des Restores. Eine lediglich angenommene Sicherung wird der bestehenden Oberfläche nicht als abgeschlossen gemeldet.

Eine aktuelle Erasureledgerentscheidung nach dem Sicherungszeitpunkt sperrt die Rückspielung bis zu einem gesondert nachgewiesenen Erasurereplay. Unbekannte Fachschemas, unvollständige Routings und fremde gleichzeitig aktive Dateiwriter werden nicht durch ein Erfolgssignal übergangen. Die PG-Verbindungssperre schützt Datenbankwriter; die äußere Prozessabnahme umfasst die verwalteten Prozesse und die bestehenden Native-Capture-Sperren, keine allgemeine OSisolation fremder Add-ons.

Docker verwendet einen getrennten Wartungshelper und eine schmale Datenauftrags-Inbox. Das Backend erhält weder dessen Wartungsprofil noch dessen Journal schreibbar. Auch ein direkter Backendstart prüft die Inbox und das read-only Launchgate vor Datenbankzugriffen. Die reale Dockerdaemon-/Compose-/Linux-Abnahme steht aus. Die vorhandene Update-Migrationsphase ist keine allgemeine PostgreSQL-Fence gegen unbekannte externe Writer; die stärkere vollständige Restore-Fence darf nicht auf ungetestete Migrationsprofile übertragen werden.

Der private Runtime-Gruppenvertrag macht fertige Archive lesbar, ohne deren Besitzer oder Schreibrechte an den Runtimeactor abzugeben: Verzeichnisse `0750`, Dateien `0640`. Ohne explizite Gruppe bleiben Archive privat. Das Dockerprofil verlangt die passende Gruppe `1000`; die schmale Inbox gehört `1002:1000` und bleibt `0700`. Wartungsprofil und externe Journale behalten `0600`. In dieser Umgebung wurde die Rechtebit-/Besitzer-/Gruppenprüfung als Benutzer `1000` ausgeführt; ein zusätzlicher Prozess unter fremder UID und ein Dockerdaemon wurden nicht ausgeführt.

Die echte Notlauf-HTTP-Gegenprobe prüft auch einen vorhandenen normalen Membertoken. Nichtadministratoren erhalten `403`; der Notlauf versucht dafür keinen AuditLog-Schreibzugriff auf seiner read-only Coreverbindung. Authentifizierung und Rechteprüfung werden getrennt vollständig abgewartet, damit ein abgelehntes oder fehlgeschlagenes asynchrones Prüfergebnis nicht als hängende HTTPanfrage zurückbleibt. Die bestehende Requestprotokollierung bleibt aktiv.

## Nachweise reproduzieren

Nach dem normalen Build und Workspace-Typecheck:

```bash
CHECKPOINT_DISABLE=1 npm run build
CHECKPOINT_DISABLE=1 npm run typecheck:workspaces
BONNI_RESTORE_TEST_PG_BIN=/absoluter/pfad/postgresql/17/bin \
BONNI_RESTORE_TEST_STUEBERL_ROOT=/absoluter/pfad/StueberlApp npm run test:restore
CHECKPOINT_DISABLE=1 npm test
CHECKPOINT_DISABLE=1 npm run test:integration
```

Die Restoreabnahme benötigt zusammenpassende PostgreSQL-17-Programme `postgres`, `initdb`, `pg_dump`, `pg_restore` und `psql` sowie das passende separate owning Stüberl-Repository. Sie startet eigene Wegwerfcluster auf Loopback und verwendet keine Produktivdatenbanken. Fehlende Werkzeuge oder Owning-Quellen führen zu einem Fehler, nicht zu einem erfolgreichen Skip. `test:restore` setzt Prisma-Checkpointtelemetrie für seine Kinder aus. Build-/Prismabefehle verwenden dieselbe lokale Abschaltung.

Aktuelle gemeinsame Ergebnisse, Dateierhalt und begrenzte Abnahmeclaims werden in `database-restore-20261225/result.json` festgehalten. Detailverträge stehen in `RESTORE-HOST-20261224.md`, `POSTGRES-RESTORE-DRIVER-20261224.md` und den owning Appnachweisen. Die Datumsnamen dieser beiden Detaildateien stammen vom Beginn der Arbeit; maßgeblich sind ihre aktuellen Inhalte und die datierte Gesamtabnahme.
