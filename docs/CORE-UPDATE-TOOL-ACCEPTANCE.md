# Core-Update über die Serververwaltung prüfen

Der gezielte Ablauf wird mit `node tools/test-core-update-tool-flow.ts` ausgeführt. Vorher ist der Core regulär zu bauen. `BONNI_UPDATE_TOOL_ADDON_ROOT` bezeichnet den vollständigen Quellstand der passenden Serververwaltung; `BONNI_RESTORE_TEST_PG_BIN` bezeichnet den getrennten PostgreSQL-17-Testwerkzeugsatz mit `postgres`, `initdb`, `pg_dump`, `pg_restore` und `psql`.

Der Helfer erstellt eine vollständige, separat mit einem kurzlebigen Testschlüssel signierte Core-Verteilung. Der Originalquellstand und die produktiven Vertrauensschlüssel werden nicht verändert. Start, veränderte Dateien, unerlaubte Umgebungs-Ausnahmen und ein unsigniertes Pending-Manifest werden vor dem eigentlichen Ablauf über die bestehende Integritätssuite geprüft.

Die eigentliche Prüfung verwendet:

- die tatsächliche NestJS-/Fastify-HTTP-Oberfläche des Core;
- den tatsächlichen lesenden Identitätsport und die vollständige Registrierung der Serververwaltung;
- deren HTTP-Client und unveränderte feste Core-Endpunkte;
- die tatsächlichen nativen Update-Center-Controller und Services;
- einen echten kurzlebigen PostgreSQL-17-Cluster, echte `pg_dump`-/`pg_restore`-Dateien, Konfigurations- und Storagekopien;
- den tatsächlichen UpdateRunner mit Signaturprüfung, HMAC-Aufträgen, privaten Journals, Hold und Schreibzaun;
- die tatsächliche Full-Cohort-Sicherung und Rücksetzung auf diesen getrennten Testdaten.

Die Identität am äußeren HTTP-Eingang ist eine synthetische Testidentität. Der zusätzliche Verwaltungscontainer bleibt absichtlich offline: Ein Core-Update darf keine Agenten-Shellbefehle ausführen. Der Dockertransport ist ein kontrollierter Testport, der Programmstände als feste Testdateien darstellt und Candidate-Datenbanken tatsächlich getrennt anlegt. Damit wird weder ein gestarteter Docker-Daemon noch eine reale Containerinstallation behauptet. Die Docker-Zielabnahme mit den tatsächlichen Images, Netzwerken, Mounts und Diensten bleibt eine gesonderte Prüfung.

Die positive Modulprüfung verwendet anfangs eine leere, tatsächlich aus PostgreSQL gelesene Registry. Ein zusätzlich eingetragener inkompatibler installierter Modulstand muss die Rücksetzung vor einer frischen Sicherung und vor dem HMAC-Auftrag blockieren. Historische `UNINSTALLED`-/`DELETED`-Einträge mit inkompatiblem beziehungsweise fehlendem Manifest müssen dagegen unverändert in der Datenbank bleiben dürfen, während die Rücksetzung erfolgreich abgeschlossen wird. Eine vollständige Abnahme vorhandener produktiver Modulpakete ist damit nicht belegt.

Die Versionen 0.1.24 und 0.1.25 sind ausschließlich synthetische Testziele dieser Prüfung. Es werden dadurch keine Releases oder real installierbaren Core-Versionen angelegt.

Der Ablauf prüft einen signierten Vorwärtsauftrag, die unmittelbar davor erstellte und validierte Sicherung, einen erfolgreichen Programmwechsel und einen frischen Rückkehrpunkt vor dem manuellen Software-Rollback. Gültige Datenbank-, Konfigurations- und Storageänderungen nach dem Update müssen bei diesem Software-Rollback erhalten bleiben. Ein zweiter, absichtlich fehlgeschlagener Cutover verändert eine echte Testdatenbank und Dateien unter geschlossenem Schreibzaun; der automatische Rückweg muss die versiegelten Daten vollständig zurückspielen und die erst im fehlgeschlagenen Stand erstellte Tabelle entfernen. Fehlende Berechtigung und eine veraltete Bestätigung werden ebenfalls über HTTP zurückgewiesen.

`docs/verification/core-update-tool-flow-result.json` enthält nur die abschließend tatsächlich bestandenen Aussagen und benennt die Transportgrenze ausdrücklich. Der gezielte Helfer beendet seine API-Prozesse und den PostgreSQL-Cluster und entfernt seine eigenen temporären Laufzeit- und Datenverzeichnisse. Eine fehlgeschlagene Zielprüfung darf nicht als erfolgreiche Gesamtabnahme ausgegeben werden.
