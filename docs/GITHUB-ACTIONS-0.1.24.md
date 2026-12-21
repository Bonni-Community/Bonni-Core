# GitHub Actions für Bonni Core v0.1.24

Der Workflow `core-x-container.yml` bleibt auf `Bonni-Community/Bonni-Core`, Zweig `x`, die Zielversion v0.1.24 und die vorhandene Root-Signatur festgelegt. Er verändert keine vorhandene Installation. Die Dateien und Tags von v0.1.23 bleiben erhalten.

## Vorbereiten

Ein Push ohne das öffentliche Freigabepaar unter `.release/core-x` führt die vollständige Vorprüfung aus: Herkunftsreferenz, Lockfile-Installation, fünf Workspaces, Typprüfung, Unit-/Frontend-/Mirror-Tests, veröffentlichte Schnittstellen und Modulverträglichkeit, HTTP-/PostgreSQL-Integration sowie Inventar und Typabdeckung.

Ein eigener Job übernimmt nur das geprüfte, an Commit und Laufversuch gebundene Quellartefakt. Er legt über das vorhandene Quellpaket-Werkzeug den v0.1.24-Entwurf an. Der Entwurfsjob besitzt eigene, begrenzte Schreibrechte; Vorprüfung und Containerbau bleiben leseberechtigt. Ein bereits veröffentlichter oder fremder Entwurf wird nicht übernommen.

Erst danach wird die endgültige Runtime gebaut. Node-, PostgreSQL- und nginx-Referenzen werden auf unveränderliche Digests aufgelöst. Die vorbereitete Inventarliste entsteht nach dem letzten Kopier- und Berechtigungsschritt. Das Zwischenimage darf ohne gültige vorhandene Root-Signatur nicht starten. Die Artefakte binden Repository, Workflow, Commit, Lauf, Versuch, Plattform, Node-Hauptversion, Root-Fingerabdruck, Archive und Image-ID.

## Extern freigeben

Die Schlüssel und das Laborpasswort bleiben lokal. Der freigegebene Runtimebestand darf weder neu gebaut noch durch eine Paketinstallation verändert werden. Nur die beiden öffentlichen Dateien `approval.json` und `CORE-INTEGRITY.json` werden im alleinigen Folgecommit ergänzt. Jede weitere Quelländerung verlangt einen neuen Vorbereitungsbau.

Die Datei des ursprünglichen Freigabepaars von v0.1.23 wird nicht als Freigabe für v0.1.24 übernommen. Der fest eingebundene Release-Schlüssel und sein Fingerabdruck werden nicht ersetzt.

## Abschließen

Der abschließende Lauf lädt das genaue ursprüngliche Image und prüft dessen Herkunft, erfolgreichen Lauf, Archive, tatsächliche Image-ID, Signatur und vollständige Runtime. Das signierte Image ergänzt ausschließlich die öffentliche Signaturdatei.

Die echte Compose-Abnahme prüft Bootstrap, Anmeldung, API-Version, Frontend, gespeicherte Identität nach Neustart und die Sperre unsignierter oder veränderter Laufzeiten. Der Web-Proxy startet bei einem ausdrücklich ausgeführten Compose-Neustart des Core mit neu. Danach installiert der Workflow das tatsächliche Offline-ZIP mit seinen enthaltenen Images und prüft erneut die Anmeldung. Die Image-ID-Prüfung und `pull_policy=never` bleiben aktiv.

Erst nach diesen Prüfungen werden `64-Bit-Bonni-Core-v0.1.24-AMD64.zip`, seine Prüfsumme und `Bonni-Core-v0.1.24-AMD64-Installation.json` im eigenen Release veröffentlicht. Der externe Installationsbeleg muss alle drei Prüfbestätigungen enthalten und `productionDeployed: false` ausweisen. Größen und SHA-256-Werte werden nach dem Upload gegen GitHub kontrolliert. Unterschiedliche bereits veröffentlichte Dateien derselben Version werden nicht überschrieben.

Eine Freigabe des Core bestätigt noch keine Stüberl- oder Hub-Installation. Diese zusätzlichen Pakete werden getrennt mit ihren vorhandenen Schlüsselbereichen und dem tatsächlichen Core-Image geprüft.
