# Verwaltete Core-x-Updates: Sicherung und Produktionsmigration

Runner 0.7.0 verwendet für das explizite Profil `core-x-managed/v1` vollständige native Kohortensicherungen. Ein älterer Runner darf reservierte Sicherungs-IDs nicht als bereits vorhandene Sicherung behandeln. Die native API prüft deshalb Version und Capability `managed-native-backup-v1`, reserviert die eindeutige Sicherungs-ID und stellt den HMAC-Auftrag sofort ein. Das spätere Anhalten des Core beendet dadurch keine noch wartende HTTP-Sicherungsanfrage.

Der Runner bindet zuerst das genaue Ausgangsimage. Unter seiner exklusiven Lease schließt er den dauerhaften Schreibzaun und den Netzwerktransport. `backup-create` erstellt die aktuelle Datenbank-/Dateikohorte über den bestätigten signierten Helper; der Runner prüft Manifest, Dateien, Profilhash, nativen Erfassungsbeleg und Grund anschließend selbst. Candidate und Produktionsmigration laufen bei geschlossenem Zaun. Dasselbe Verfahren gilt vor einer manuellen Software-Rücksetzung; dort werden zusätzlich der gebundene Modulbestand und die Vorgängerkompatibilität vor und nach der Sicherung geprüft. Erfolgreich zurückgesetzte Software überschreibt weiterhin keine späteren Geschäftsdaten.

Unterbrochene Sicherungen besitzen einen privaten Root-Auftragsbeleg. Nur eine zum authentifizierten Installationsclaim oder zur bestätigten Rücksetzabsicht passende Reservierung darf unter dem vorhandenen Zaun weiterlaufen. Ein fremder Sicherungsauftrag bleibt gesperrt. Vor der ersten Produktionsmutation kann der Runner nach der Sicherungswiederaufnahme auf das genaue Ausgangsimage zurückkehren, ohne alte Daten einzuspielen.

## Releasegebundener Migrationsplan

Das signierte Zielimage muss `apps/backend/ops/managed-update-plans/<Ausgangsversion>--<Zielversion>.json` enthalten. Es gibt keinen automatischen Vollketten-Fallback. Der Plan enthält genau:

- `protocol: bonni.core-x-migration-plan/v1`, `currentVersion` und `targetVersion`;
- `historyInventory`: das vollständige sortierte Inventar aller mitgelieferten Ops-SQL-Dateien mit Namen und SHA256 der Originalbytes;
- `applyMigrations`: die ausdrücklich freigegebene, sortierte Teilmenge dieser Dateinamen.

Die bestehenden Ops-Prüfungen prüfen alle betroffenen Core-Ledger vor der ersten Mutation auf unbekannte Einträge, Hashabweichung und Reihenfolge. Die tatsächlich ausgewählten SQL-Dateien und ihre Ledgertransaktionen werden ausgeführt; historische SQL-Dateien werden nicht als angewendet erfunden. Fehlender Plan, unvollständiges Inventar oder fehlende autoritative Domänenschemata führen zum Abbruch. Dieser Vertrag ist keine allgemeine Core43-Migration und ersetzt keine modulbezogenen Upgradeverträge.

## Ablauf unter dem Zaun

`production-migrate` verwendet das geladene Zielimage. Der private Root-Auftrag bindet den ursprünglichen HMAC-Auftrag, dessen Übernahmezeit, das signierte Release, Archivbytes, Sicherungs-ID, Ausgangs-/Zielimage und den abschließenden Cutover-Snapshot. Der Helper prüft diese Belege erneut und verlangt den passenden dauerhaften Zaun sowie geschlossenen Netzwerktransport.

Für jede gebundene physische Datenbank und Datendomäne, einschließlich Reserve und gegebenenfalls lokalem Ziel, werden zuerst sämtliche autoritativen Prisma-Schemata vorbereitet. Danach hält der Helper dieselbe Kohorten-Advisory-Lease und setzt die Datenbank-Verbindungsgrenzen vorübergehend auf null. Bestehende fremde Sitzungen werden beendet. Nur die administrative Wartungsidentität kann währenddessen migrieren. Runtime-Rollen, ihre Passwörter und die normalen verschlüsselten Routingdateien werden nicht neu erzeugt.

Der Helper verwendet die vorhandenen Domänen-SQL-Upgrades, Prisma ohne `--accept-data-loss`, Eigentümer-/Rechtezuordnung und das bestehende Zeilenjournal. Das explizite Ops-Delta läuft Reserve zuerst. Danach werden Journaltrigger erneuert und historische Zeilenbeschreibungen gegen die aktuelle Tabellenbeschreibung geprüft. Eine Schemaänderung mit alter unvereinbarer Journalhistorie benötigt eine ausdrücklich dafür geschriebene Upgrade-Migration; die bestehende Restore-Prüfung wird dafür nicht gelockert. Die Emergency-Leser werden unter demselben Zaun mit ihrem eigenen Vertrag vorbereitet. Erst nach allen Prüfungen kehren die ursprünglichen Verbindungsgrenzen zurück.

Ein Fehler bleibt geschlossen. Vor dem dauerhaften Ziel-Commit verwendet der bestehende Runner die tatsächliche vollständige Kohortenwiederherstellung. Der Restore bindet sowohl den aktuellen, vor dem Restore zu sichernden Datenbankkatalog als auch den ursprünglichen gewünschten Katalog. Dadurch wird etwa die während der Migration gesetzte Grenze null als aktueller Sicherheitszustand geprüft und nach der Wiederherstellung trotzdem die ursprüngliche Grenze zurückgegeben. Eigentümer, ACL und Einstellungen bleiben ebenfalls quellgebunden.

PostgreSQL 16 und 18 werden jeweils mit passenden Server-/Clientversionen und eigenem festen Compose-Template geprüft. Datenvolumen werden nicht zwischen Hauptversionen wiederverwendet oder konvertiert.

## Prüfbelege und Grenze

`tests/core-x-production-migration.integration.ts` verwendet getrennte echte PostgreSQL-16-/18-Cluster, den tatsächlichen Schemaaufbau, reale HMAC-/Releaseprüfung, native Sicherungen, echte Prisma- und Ops-Ausführung, tatsächliche Zeilenjournal-Replikation und die echte Kohortenwiederherstellung nach einer partiellen Mutation. Runtime-Passwörter, Routingbytes, Dateien, ursprüngliche Verbindungsgrenzen und die anschließende Runtime-Anmeldung werden geprüft. Die zusätzliche Historienprüfung erzeugt normale Journalzeilen, ändert anschließend das Schema und verlangt den geschlossenen Abbruch.

Die Testimages und Releasepläne sind ausschließlich isolierte Fixtures. Die Emergency-Provisionierung ist in dieser Produktionssuite ein ausdrücklich separater Port und wird in den Emergency-Suiten selbst mit echten Rollen geprüft. Die Programmdateibindung der Produktionssuite verwendet Fixturedateien; sie ist kein Test eines signierten Containerstarts. Der aktuelle Beleg sind die beiden PG-Ergebnisdateien und das Protokoll im Prüfverzeichnis, nicht die bloße Existenz eines Tests.

Diese Belege ersetzen weder den signierten Containerbau noch eine echte Docker-Abnahme. Die ausführbare Aufnahme des verwalteten Profils bleibt bis zu dieser Abnahme im Quellcode gesperrt. Der bestehende Core43 mit seinen eigenen Bind-Mounts wird damit nicht automatisch übernommen. Keine Veröffentlichung und keine Produktionsänderung gehören zu diesen lokalen Prüfungen. Die neue Core-x-Restore-Grundlage wird nicht stillschweigend in den älteren main-Stand ohne diese Grundlage kopiert; der dokumentierte manuelle Rücksetzabgleich bleibt davon getrennt.
