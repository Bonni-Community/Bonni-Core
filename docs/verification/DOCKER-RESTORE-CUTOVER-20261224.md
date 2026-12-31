# Docker-Restore und Cutover · 24.12.2026

Der bestehende Update-Runner bearbeitet Datenjobs unter seiner vorhandenen privaten Singleton-Lease vor Lifecyclebefehlen und neuen Updateclaims. Ein verwaister Helper wird vor Wiederaufnahme anhand fester Compose-Projekt-/Servicelabels gestoppt. Hier steht kein Dockerdaemon für eine echte Betriebsabnahme zur Verfügung.

| Prozess | Zugriff |
| --- | --- |
| Active/Emergency | Schmales Requestvolume unter `/run/bonni-restore/requests`; Launchgate RO; kein Wartungsprofil, Socket oder RW-Hostpaket |
| Runner | Bestehender Docker-Socket und private Lease; Targetstorage und neue Inbox RO; `DAC_READ_SEARCH` für deren Actorowner; kein Wartungsprofil |
| Restorehelper | Bestätigtes, auf echte Image-ID gepinntes `SYSTEM_IMAGE`; privates Profil/Journal; feste RW-Datenwurzeln; kein Socket/HTTP-Port |
| Inboxinitializer | Nur Request- und öffentliches Gatevolume; keine Datenbank, kein Wartungsprofil/Socket |

Der Initializer erzeugt den Childmountpunkt im Gatevolume vor dessen RO-Backendmount. Inboxowner ist1002:1000 mit0700, Requests0600. Die feste Writerliste enthält Proxy, Active, Emergency, Candidate, Bootstrap-/Migrationspfade und alle alten Snapshotservices einschließlich Cleanup. Der private Job wird alle fünf Sekunden nach erneuter tatsächlicher Docker-Offprüfung erneuert und läuft nach15Sekunden ab. Falsche oder abgelaufene Job-/Projekt-/Image-/Befehlsbindungen erreichen keinen Hostport.

Hostcode bleibt RO unter `/host-program`. Restaurierte Konfiguration liegt in `BONNI_HOST_CONFIGURATION_ROOT` (standardmäßig `runtime/configuration`), nicht im Programmbaum. Der Hostvalidator prüft reale Pfade; der Helper zusätzlich Geräte-/Inodeidentitäten der sichtbaren Backendahnen gegen die Datenwurzeln. Das root-eigene0600-Wartungsprofil muss außerhalb der Backup-/Restore-/Programmwurzeln liegen. Ein fehlendes Profil meldet fehlende Capability und erzeugt keine Wartungsberechtigung. Archive benötigen den ausdrücklich gebundenen Runtime-Gruppenvertrag; die Inboxownerregel verleiht keine Fachrechte.

Die tatsächliche `CORE-INTEGRITY.json` des Release-Buildkontexts wird nach `/CORE-INTEGRITY.json` und `/restore-program/CORE-INTEGRITY.json` kopiert. Ein fehlender Beleg lässt den Build scheitern. Ein Hostpaket ist kein Beleg für ein anderes Image. Die vorhandene vollständige `verifyOwnRoot('/')`-Pfadinventur bleibt unverändert. Eine möglicherweise bereits zuvor bestehende Unvereinbarkeit des flachen Dockerlayouts mit dem Monorepo-Integritätsprofil bleibt eine offene reale Docker-Betriebsprüfung.

Der Cutoveradapter erstellt echte Fullcohortarchive über denselben PG-Driver. Das vor Migration tatsächlich inspizierte Objekt-/Securityinventar wird außerhalb restaurierter Daten versiegelt und an Snapshotmanifest, Workflow, Backup, Profil und Ausgangsimage gebunden. `database/database.dump` ist eine echte bytegleiche Kopie des kanonischen Core-physical-Dumps. Beide unabhängigen Snapshotverifier prüfen den erweiterten Cohortvertrag und das vollständige kanonische Dateiinventar.

Rollback verwendet dieselbe Hostfactory, denselben Coordinator, denselben verpflichtenden Erasure-/Dateiport und dieselben App-/Mirror-/Authteilnehmer wie Fullrestore. Alte Restore-Security und frisches Safetyinventar sind getrennt. Intern erzeugte Cutoverrequests werden beim Resume an privaten Jobmarker, tatsächlich HMAC-authentifizierten Updateclaim und bestehende Transactionfence gebunden. Eine gewöhnliche Adminanfrage erhält dadurch keine Updateautorität. Der alte direkte Ein-Datenbank-Drop/Restore-CLI führt keine PostgreSQLmutationen mehr aus. Historische Snapshots ohne belegte Kohorte bleiben kontrolliert gesperrt.

Automatischer Update-Cutover unterstützt das Modell, in dem alle fachlichen Writer zum verwalteten Coreprozess gehören. Native Capture bleibt durch die bestehende dauerhafte Präsenz-/Quiescence-Sperre ausgeschlossen. Die spätere separate Produktionsmigration ist keine globale Connectsperre gegen unbekannte externe Writer; eine globale Updategarantie oder Zero-Downtime wird nicht behauptet. Fullrestore selbst besitzt dagegen den echten datenbankweiten ALLOW_CONNECTIONS-/Terminate-Zaun und veröffentlicht alle neuen Kataloge vor gestufter Verfügbarkeitsfreigabe.

Gezielte Endabnahme: **37/37 Bridgefälle**,0Skips,Exit0,6,22s; **1/1 echte Fullcohort-Cutover-PG-Probe**,0Skips,Exit0,4,57s; strikter gezielter TypeScriptcheck Exit0. Die PG-Probe prüft Capture, neuere Livetabelle, älteres wiederhergestelltes Schema, tatsächliche Authinvalidierung, Datei-/Programmbeleg, idempotenten Resume und Native-Capture-Gegenprobe. Protokoll: `full-cohort-cutover.log`. Hinzu kommt der **8/8 Driverlauf** in `POSTGRES-RESTORE-DRIVER-20261224.md`.

Es gab keine reale Docker-/Compose-Betriebsfreigabe, vollständige Container-Integritätsprüfung oder Host-/Daemon-Neustartabnahme. Nichts wurde installiert oder veröffentlicht.
