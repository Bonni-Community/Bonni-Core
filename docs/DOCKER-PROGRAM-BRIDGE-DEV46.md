# Core46 · persönliche Docker-Programme

Die Einbindung übernimmt den geprüften Core43-Entwurf in den aktuellen Core45-Aufbau mit gemeinsamem Dashboard. StüberlApp31 muss für diese globale Startmenüfunktion nicht durch Stüberl38 ersetzt werden. Die frühere appinterne Stüberl38-Erweiterung bleibt eine getrennte Option.

Das gemeinsame Dashboard erhält die beiden Startmenüaktionen „Programme“ und „Software installieren“ nur bei aktueller persönlicher Berechtigung und tatsächlich aktivem `addon.docker`. Die aktive Modulabfrage ist an Token und Konto-/Organisationskontext gebunden; verspätete Antworten des vorherigen Kontos können keinen Zugriff anzeigen. Andere Add-on-Kennungen werden nicht als künstliche Apps registriert.

Nur der überprüfte RPC-Kanal des Docker-Add-on-Frames darf ein persönliches Programmfenster anfordern. Core führt den Bootstrap selbst aus: ausschließlich ein fester HTTPS-Pfad unter seinem eigenen Ursprung, ohne Umleitung. Den Core-Bearer übernimmt nur dieser Hostrequest; er erscheint weder im isolierten Add-on-Kontext noch in einer Vieweradresse. Der Viewer bekommt ausschließlich den vom Host ausgelieferten geprüften noVNC-Client. Der Gateway muss weiterhin Besitzer, Grant und Ursprung serverseitig kontrollieren und darf kein Container-HTML unter dem Core-Ursprung ausliefern.

Die Programmfenster gehören dem Core-Shell-Lebenszyklus. Minimieren oder die Rückkehr zum Dashboard hält dieselbe Ansicht und die laufende Sitzung offen. „Ansicht schließen“ schließt die Ansicht, ohne einen Programmstopp vorzutäuschen; Beenden bleibt die ausdrückliche Besitzeraktion des Add-ons. Tokenwechsel, Konto-/Organisationswechsel oder verlorene Berechtigung schließen die lokalen Ansichten und beenden die regelmäßige Grant-Erneuerung. Eine abgewiesene Erneuerung entfernt den Viewer. Serverseitiger Grantentzug wird nicht durch reine UI-Bereinigung behauptet.

Docker-Zustandsänderungen werden weder vom RPC-Client noch vom internen nginx an ein Emergency-Backend wiederholt. Die bestehende aktuelle Desktop-, Profil-, Dokumenten- und Appnavigation bleibt erhalten.

## Lokale Prüfung

`apps/frontend/tests/program-sessions-host.test.mjs` prüft neun Fälle mit tatsächlicher DOM-/React-Ausführung: HTTPS und feste Pfade, geheime Hostauthentifizierung, fremde/abgewiesene Bootstrapziele, verspätete Antworten, Benutzerwechsel, abgewiesene Erneuerung, Minimieren/Wiederherstellen über Dashboardnavigation, native Startmenüaktionen und die genaue RPC-Kanalbindung. Ein tatsächlich fehlschlagender Docker-POST wird vom echten API-Client nicht an Emergency wiederholt; normale Routen behalten ihr Failover. Zusammen mit den acht vorhandenen Desktop-Regressionstests: 17 bestanden, keine Fehler oder übersprungenen Tests. Der Frontendbau ist erfolgreich.

Diese Prüfung ersetzt keine native BoCo-/HTTPS-/Mailabnahme oder Produktionssignatur. Die neue Installer-/Publisher-Freigabekette, die private Runner-Konfiguration und ein tatsächlich erreichbarer Gateway müssen unabhängig eingerichtet werden. Private Schlüssel, Runtime-Scopes, Core-only-Auslieferungsgrenzen und Container-Schutzregeln werden durch diese Frontendänderung nicht verändert.
