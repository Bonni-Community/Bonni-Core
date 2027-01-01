# StüberlApp v0.0.6 und Bonni Core 0.1.23

Der App-Umbau und der zugehörige Core-Code sind lokal implementiert und geprüft. Es wurde nichts veröffentlicht, auf GitHub übertragen, produktiv signiert oder installiert. Das App-Laufzeitpaket ist ausdrücklich `unsigned-runtime-only` und `installable=false`.

## Gemeinsamer Stand

Die StüberlApp verwendet die separat versionierten SDK-/Zod-/OpenAPI-Verträge des Core. Native HTTP-Aufrufe und WebSocket-Tickets laufen über NestJS/Fastify und die bestehenden Core-Berechtigungen. Die App bleibt ein separates Repository. Hub und Kontor behalten ihre bestehenden Modulgrenzen. Die App verwendet den Core-Logger mit Korrelations-ID; ein zusätzlicher Redis-/BullMQ-Dienst ist für die Stüberl-WebSockets nicht erforderlich.

Die bestätigte Mitglieder-, Barkeeper- und Dokumentenoberfläche bleibt erhalten. In dieser Abschlussrunde ändern sich an Produktions-Frontenddateien nur Versions- und Buildmetadaten. Eine bestehende Geräte-Testprüfung wartet jetzt begrenzt auf den gerenderten Status statt auf feste 25 Millisekunden.

Die gemeinsame V2-Echtzeitschnittstelle liefert konsistente Snapshot-/Delta-Cursor und dauerhafte Revisionen. Erstfreigabe und Wiederanbindung erfolgen über einen ausdrücklichen vertrauenswürdigen Hostwartungsaufruf. Ein normaler App-/Core-Neustart erstellt keine Freigabe und dreht keine Generation. Fehlender oder unpassender Nachweis sperrt V2; die bisherige V1-Schnittstelle bleibt verfügbar.

Der Core bindet die Freigabe an Programmhash, tatsächlichen Datenbanknamen und OID, Ziel und Endpunkt, App-Generation sowie aktuelle Routingdateien. Er speichert den höchsten beobachteten Revisionsstand und widerruft die Freigabe vor Routingänderungen oder Fullsync dauerhaft. Der Broker prüft die Hostfreigabe zusätzlich zur Appregistrierung selbständig. Tickets und offene WebSocket-Verbindungen werden bei Widerruf geschlossen.

Die Cluster-ID ist ein Nachweis der privilegierten Hostwartung. Der Laufzeitactor erhält dafür keine zusätzlichen PostgreSQL-Katalogrechte; er prüft die genannte Datenbank-/Endpunkt-/Generationsbindung. Eine externe bitweise Clusterersetzung außerhalb der kontrollierten Hostabläufe ist kein geprüfter Betriebsweg.

## Installation und Wiederherstellung

Der Core-Installer validiert bei vorgebauten Appclients den deklarierten Schema-Upgradeplan und wendet ihn vor Registrierung beziehungsweise Rückgabe eines gecachten Clients an. Ein belegtes vorheriges Appschema wird additiv aktualisiert; bestehende Fachzeilen und alte Migrationsledgerzeilen bleiben erhalten. Pakete ohne deklarierten Upgradeplan behalten ihren bisherigen Installationsweg.

Der Host prüft tatsächlichen Schreibstopp, private Wartungsautorität, Datenbankziele und owning Appdateien. Erst dann rotiert die App ihre eigene Generation. Der unveränderliche Vorgangsplan und die App-Receipts erlauben Wiederaufnahme nach verlorenem Commit-ACK oder fehlgeschlagener Dateiveröffentlichung. Eine konfigurierte Reserve erhält dieselben Zeilenbilder und Receipts vor der Freigabe.

Nach einem abgeschlossenen Restore werden dessen Journal und Claim bei einer ausdrücklichen neuen Bindung unveränderlich archiviert. Das vorhandene Bootgate und seine begrenzte Programmfreigabeliste bleiben erhalten. Crashpunkte vor und nach Veröffentlichung, Archivversiegelung und Zeigerentfernung sind geprüft.

Der Betreiber benötigt das vorhandene private Wartungsprofil mit den tatsächlichen Targets und gepinnten, bereits signaturgeprüften Appdateien. Es wird nicht aus Backenddaten automatisch erzeugt. Befehle und Profilanforderungen stehen in [STUEBERL-REALTIME-BETRIEB.md](STUEBERL-REALTIME-BETRIEB.md).

## Ausgeführte lokale Abnahme

| Prüfung | Ergebnis |
| --- | --- |
| Frischer Core-Bau und gemeinsame Typprüfung | bestanden |
| Signierte Core-Regressionsrunde | 845/846 bestanden; ein AF_UNIX-Test plattformbedingt ausgelassen; Mirror-Journal 15/15 und Core-Frontend 337/337 |
| App-Bau, Typen, Runtime und Architektur | bestanden |
| App-Fach-/Backendtests | 63 bestanden, keine Fehler oder Skips |
| Gesamte App-Frontendregression und Desktop | bestanden; Desktop 31/31 |
| Vollständiges App-Laufzeitpaket | 5/5; 727 Payloaddateien, 53.725.849 Bytes |
| Tatsächliche Registrierung, Barkeeper-Buchung, Auth, SDK und native WebSockets | 11/11 mit echter temporärer PostgreSQL-Appdatenbank |
| Freigabe, Broker und vorgebauter Schema-Upgradepfad | 19/19, einschließlich belegter echter PostgreSQL-Datenbank |
| App-eigene Restoregeneration mit Rollen, Mirror, Konkurrenz und ACK-Verlust | 13/13, echte PostgreSQL-Instanz |
| Host-Publikation, Reader, Profil und Bootgate | 29/29 |
| Tatsächlicher Hostablauf mit Einzel-DB sowie Canonical und Reserve | 2/2 mit PostgreSQL 17 und echten Dump-/Restorewerkzeugen |
| Docker-/lokaler Wartungsaufruf und Stillstandsbelege | 55/55 |

Die simulierten Identitäts-/Mitgliedsdaten in der End-to-End-Abnahme sind Testfixtures. Appregistrierung, Fachbuchung, App-Datenbanktransaktionen und Nest/Fastify-/WebSocket-Verarbeitung laufen mit den tatsächlichen Implementierungen. Keine produktiven Daten wurden verwendet.

Die vollständige signierte Core-Regressionsrunde (`npm test`) endete mit Exit 0: 845 bestandene Unitfälle, ein wegen gesperrtem AF_UNIX-Bind ausgelassener privater Add-on-Callbacktest, anschließend bestandene Mirror-Journal- und Core-Frontendprüfungen. Die tatsächliche Stüberl-Nest/Fastify-/WebSocket-Abnahme verwendet TCP und bestand separat 11/11. Die temporäre Testsignatur verwendet ausschließlich die bestehende isolierte Testdistribution mit flüchtigem Testaussteller; das ist keine Produktionssignatur.

Der erste Gesamtlauf hatte zwei Fehler: ein neuer Integrationstest benötigte ein außerhalb der kopierten Core-Testdistribution liegendes App-Repo; er ist jetzt ausdrücklich von den selbständigen Unitfällen getrennt und wurde real zusätzlich ausgeführt. Ein unveränderter USB-Worker-Test überschritt unter paralleler Last sein vorhandenes Zeitlimit. Im abschließenden vollständigen Lauf bestand er ohne Änderung an USB-Code oder Produktionszeitlimits. Ursprüngliches Fehlerlog und endgültiges Ergebnis bleiben im Quellpaket erhalten.

## Quell- und Payloadbindung

App-Quellcommit: `a6a685469b4003a9cdd67acc9a1b9904a7d40663`. App-Quellbaum: `1535ba0bb3d90861c34ef2cd9d9053c13cdbb54d`. Der vollständige Buildquellhash `e44414ab53143cd38d64bacbc0e460c7ef8909758df8ff663fc863c7438c1c2c` ist mit allen 1.263 Buildquell-Dateien des Commits abgeglichen. Der Payloadbaum lautet `c705d4cecd6925e281f67e0077edb88ec5f12be2e8a1d2827fdbb81eaa98083b`.

Die beigefügte Core-Ergänzung gehört zu diesem Appstand. Eine Versionsanzeige `0.1.23` allein weist die neue Hostfreigabefunktion nicht nach. Ältere Corestände ohne diesen Port halten die App-V2-Freigabe geschlossen und verwenden weiterhin V1.

## Verbleibender Betriebsschritt

Für die reguläre Installation fehlen noch die Produktionssignaturen mit dem vorhandenen autorisierten Linux-Profil und die Abnahme auf dem tatsächlichen Linux-Ziel. Die automatische Freigabeprüfung hat das Öffnen des Signierprofilverzeichnisses abgelehnt, weil dort private Signierdaten liegen können. Diese Ablehnung wurde nicht umgangen. Der fertige Quellcode und der vollständige unsignierte Payload sind unabhängig davon gesichert. Eine Veröffentlichung ist nicht Teil dieses Auftrags.
