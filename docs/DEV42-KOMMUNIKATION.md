# Bonni Core x DEV42

Stand 14. Dezember 2026. Diese Lieferung ergänzt die gemeinsame Chat-/Info-Bedienung der StüberlApp x DEV23.

## Änderung

Der persönliche Core-Bereich übergibt das tatsächlich geöffnete App-Modul an das vorhandene Chat-Dock. Wenn dort die StüberlApp geöffnet ist, blendet Core seinen separaten Chatknopf aus. Chatpanel, Kontenauswahl und vorhandener Messenger bleiben über die bestehende Core-Aktion erreichbar. Im bestätigten App-Kontext meldet Core für die StüberlApp die Zuständigkeit für den gemeinsamen Knopf. Andere Bereiche behalten ihren bisherigen Chateinstieg.

StüberlApp x DEV23 zeigt Chat links und Info rechts in einem gemeinsamen Bedienelement. Ein gemeinsamer Hinweiszähler und eine gemeinsame Hervorhebung gelten für den gesamten Knopf. Die StüberlApp benötigt hierfür mindestens Core x DEV42. Es werden keine neuen Chat-, Benachrichtigungs- oder Datenbankberechtigungen eingeführt.

Der bereits vorhandene Core x DEV41 mit Bonni Helfer wurde als weitere Quelle abgeglichen. Der Helferdienst, seine Anbindung an die Moduldienste und seine Tests sind unverändert aus diesem Stand übernommen. DEV42 bewahrt diese bestehende Ergänzung.

## Prüfung und Grenzen

Build und Typprüfung der x-Linie bestanden. Die Core-Prüfungen mit 49 Basistests einschließlich Bonni Helfer, 14 Abgleich-Journaltests und 50 Frontendtests bestanden. Die allgemeine Integration mit temporärem PostgreSQL bestand für Datenbankaufbau, Backendregressionen, vollständiges Core-HTTP, Rechte und Integrationen sowie den bestehenden Abgleich. Unveränderte Herkunft, Portierung und Typbestandsaufnahme wurden geprüft. Die Bestandsaufnahme meldet weiterhin vorhandene Typisierungslücken. Vollständige Typisierung wird durch diese Lieferung nicht behauptet.

Die entsprechende Frontendänderung wird auch auf main gepflegt. Dort bestanden Frontendbau, Typprüfung und 50 Frontendtests. Die reguläre Backend-Linie wurde durch diese Oberflächenänderung nicht fachlich verändert. Die native StüberlApp-Prüfung erfolgte ausschließlich mit Core x DEV42, Hub DEV.10, HocketApp DEV29 und getrennten temporären PostgreSQL-Datenbanken. App-Chat, Infofenster, fehlender doppelter Core-Knopf, unveränderte Produktabmessungen, responsive Bedienung und Neustart bestanden.

Es wurde keine Chatnachricht versendet. Der Messenger muss weiterhin eingerichtet sein. Keine Installation auf dem BoCo-Server. Das Paket enthält den Core und seine gebauten Oberflächen. App- und Add-on-Testkopien, Medien aus dem Testlauf, node_modules und lokale Zugangsdaten sind nicht Bestandteil der Lieferung.
