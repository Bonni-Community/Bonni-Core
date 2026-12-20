# Core x DEV43 – Portal und Hintergrund-Helfer

Dieser Stand setzt die Bereinigung der gezeigten Core-Oberflächen um. Die allgemeine Seite „Mitglieder / Mein Dashboard“ und ihr Eintrag im Benutzermenü entfallen. Apps öffnen ihre eigene Oberfläche. Für eine bereits autorisierte native MEMBER-Ansicht wird der vorhandene App-Einstiegskontext weitergegeben. In Stüberl führt dies in die persönliche Benutzeransicht. Lager-, Verwaltungs- und Terminalzugänge erhalten dadurch keine zusätzlichen Rechte.

Die beiden alten Helfer-App-Ziele `app.bonni-helfer` und `app.bonnihelfer` werden nicht mehr als App-Kacheln angeboten. Alte Links zu diesen Zielen oder zur zurückgezogenen Mitgliederseite führen zur Portalübersicht. Andere unbekannte Apps behalten ihre bisherige Fehlermeldung. Die Bereinigung unterdrückt nicht pauschal Modulfehler.

## Helfer als Add-on

Der passende Helferstand ist `addon.bonni-helfer` 0.0.1-x-DEV3. Er besitzt weder Frontend noch App-Menü, Benutzerprofile, Browser-RPC oder eigene Chat-/Status-HTTP-Routen. Er stellt den internen Moduldienst `documentEvaluation` bereit. Core bestätigt den aufrufenden Kontext. Der Helfer akzeptiert die Belegauswertung aus `addon.capture` mit aktivem Benutzerkonto.

Capture DEV.53 konsumiert ausschließlich diesen neuen Anbieter. Kontor DEV.135 enthält die zugehörigen Capture-Bibliotheken. Die vorherigen Funktionen für Belegvergleich, Bildhinweise, bestätigte Korrekturen, Warteschlange und Prüfprotokoll bleiben bestehen. Die bisherige regelbasierte Core-Schnittstelle `bonni.helfer/v1` bleibt eigenständig erhalten.

## Daten und Berechtigungen

Entfernt werden die genannten Anzeigen und Einstiege. Der native Core-Mitgliedervertrag, Benutzerkonten, App-Profile, Daten und Berechtigungen bleiben erhalten. Es gibt keine automatische Neuzuweisung und keinen Zugriff auf eine produktive Datenbank während der Paketvorbereitung.

Die bereits gesondert für Core DEV40 bereitgestellte Korrektur des persönlichen Profilvertrags wird im aktiven DEV43-Quellstand erhalten. Persönliche Add-on-/Plug-in-Profile verwenden damit den bestehenden Vertrag des Identitätsverbrauchers. Deklarierte Berechtigungen bleiben auf den eigenen Modulnamensraum begrenzt. Die technische Identität und der unveränderte Identitätsverbraucher bleiben getrennt. Der Stand führt weder eine Root-Zuweisung noch einen pauschalen Profilabgleich aus.

## Aktualisierungsfolge

1. Vor dem Austausch die installierten Programmstände und Daten sichern.
2. Die bisherige Helfer-App `app.bonni-helfer` über die native Modulverwaltung deaktivieren und deinstallieren. Damit werden auch deren alte Chatdateien und Frontend-Einstiege entfernt. Nicht nur die neue Add-on-Datei zusätzlich neben die alte App legen.
3. Core x DEV43 mit seiner gebauten und geprüften Oberfläche bereitstellen. Die vorhandenen Daten und Einstellungen erhalten.
4. Helfer-Add-on DEV3, Capture DEV.53 und Kontor DEV.135 über die native Modulverwaltung bereitstellen und aktivieren. Für Stüberl wird dessen eigene aktuelle x-Oberfläche benötigt, beispielsweise der geprüfte DEV27-Stand.
5. Nach dem erforderlichen Core-Neustart Portal, Benutzermenü, alte Lesezeichen und den persönlichen App-Einstieg prüfen. Anschließend die Belegauswertung mit einem freigegebenen Testbeleg ausführen.

Das Add-on löscht oder deaktiviert keine anderen Module selbst. Die Deinstallation der alten App bleibt ein ausdrücklicher nativer Installationsschritt. Die neuen Pakete benötigen keine fachliche Schemaänderung.

## Prüfung und Herkunft

Build, Typprüfung, Core- und Oberflächentests sowie die nativen Modul- und Profilverträge werden für diesen Stand geprüft. Die Add-on-Prüfung verwendet den tatsächlichen Core-Manifestvalidator und Moduldienst mit kontrollierten Modellantworten. Sie bestätigt keinen echten Modelllauf auf BoCo.

Die Herkunftsreferenz `migration/typescript` bleibt unverändert. Alle 1.727 ursprünglichen Dateien wurden gegen die vorhandenen SHA-256-Werte geprüft. Der dokumentierte `reviewedMainCommit` wird nicht auf einen neuen Commit gesetzt. Die Änderung betrifft die aktive x-Oberfläche und die erhaltene x-Profilkorrektur. Die Git-Abstammung kann aus dem gelieferten Quellarchiv ohne Git-Metadaten nicht erneut geprüft werden. Der Portierungsprüfer führt die beiden ausdrücklich zurückgezogenen Frontenddateien als gezielte Ausnahme und fordert weiterhin alle anderen ursprünglichen Laufzeitressourcen.

Die fertigen Archive ersetzen noch keine Installation auf BoCo. Für den Live-Austausch sind die administrative Sitzung und der abschließende Bedienungstest erforderlich.
