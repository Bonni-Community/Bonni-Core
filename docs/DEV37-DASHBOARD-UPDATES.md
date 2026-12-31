# Dashboard und Aktualisierung im Control Center

Prüfstand vom 13. Dezember 2026 für Bonni Core 0.1.22-x-DEV37.

## Bedienung

Ein Klick auf „Control Center“ schließt das Versionsfenster und das mobile Menü und führt unter `/control-center` zum **Dashboard**. Das Kachelsymbol öffnet das Bonni-Hauptmenü, die Tür meldet weiterhin ab. Über die Versionsnummer und „Aktualisierung öffnen“ ist die Detailansicht auch ohne gefundenes Update erreichbar.

## Warum die Suche kein DEV36 anbieten konnte

Beim [GitHub-Release v0.1.22](https://github.com/Bonni-Community/Bonni-Core/releases/tag/v0.1.22) vom 29. November 2026 enthielt die Liste der veröffentlichten Dateien bei der Prüfung ein AMD64-Installationsarchiv und dessen SHA-256-Prüfsumme. Es gab dort weder das erwartete `manifest-AMD64.json` noch ein zugehöriges OCI-Updatearchiv. Die Releasesuche von DEV29 erwartet ein signiertes Manifest für den Kanal `stable`. Eine x-DEV-Version gilt dort als Vorabversion. Das Hinzufügen einer Prüfsumme zu einem Quellarchiv macht daraus kein Release für den Updater.

Für lokale Entwicklungsupdates existiert ein eigener Weg. Dieser verlangt ein vorbereitetes Verzeichnis mit `bonni-source-update.json`, einem passenden Ausgangsstand und einem bereiten Installationsdienst. Im Produktionsmodus sind neue lokale Quellupdates deaktiviert. Die übergebenen Quellarchive DEV29 und DEV36 sowie diese Lieferung sind keine solchen Pakete.

DEV29 und DEV36 verwenden für die Suche denselben Code. Fehlt auf dem Server `BONNI_UPDATE_MANIFEST_URL`, überspringt das Backend die Online-Abfrage. Auch eine fehlgeschlagene Abfrage kann eine reguläre HTTP-Antwort mit einem Warnhinweis liefern, damit geprüfte lokale Pakete verfügbar bleiben. Die bisherige Oberfläche hat nur fehlgeschlagene HTTP-Aufrufe behandelt und den Warnhinweis verworfen. Ein genauer Nachweis des damaligen Serverzustands erfordert das konkrete Protokoll des Versuchs. Die Reproduktion verwendet simulierte Serverantworten.

## Was sich ändert

- Die Oberfläche zeigt eine unvollständige Prüfung, einen fehlenden Online-Zugang, Fehler bei der lokalen Paketprüfung und eine fehlende Modulfreigabe getrennt an. Bei HTTP 404 erklärt sie, dass die Versionsdatei fehlt.
- Das Menü und die Update-Seite teilen sich den letzten Prüfhinweis. Eine erfolgreiche Folgeprüfung löscht die Warnung. Die Anzeige nennt bei einem gesperrten Release die betroffenen Module oder den Status des Update-Diensts.
- Die Online-Prüfung bleibt auf den bestehenden Kanal beschränkt. Es wurden weder Signaturprüfung noch Installationsrechte, Datenbank oder Produktionskonfiguration geändert.

## Was für ein Update noch erforderlich ist

Für eine stabile Version müssen das signierte Manifest und das Systemimage gemeinsam veröffentlicht sein. Auf dem Zielsystem müssen die passende Quelle, der öffentliche Prüfschlüssel und der Update-Dienst eingerichtet sein. Das Network-Modul benötigt eine Freigabe für die konkrete Zielversion. Bei einem separaten Test-Build für BoCo ist die für Webzugriff und Terminal eingestellte Adresse `https://bonni.bonni-core.org` beizubehalten. Vorherigen Stand und Daten sichern. Erst nach Prüfung des neuen Containers umschalten.

## Prüfung und Grenzen

Die Frontend-Änderungen sind auf den lokalen Git-Zweigen main und x identisch. Beide bestanden jeweils 49 Frontendtests, die Frontend-Typprüfung und einen Produktionsbuild. Im lokalen Cache standen Vite 5.4.21 und happy-dom 18.0.1 zur Verfügung. Die im Projekt hinterlegten Versionen 7.3.8 und 21.0.4 blieben unverändert. Die Tests ersetzen daher keinen vollständigen Build mit den festgeschriebenen Abhängigkeiten.

Chromium reproduzierte in DEV29 den Sprung zum Hauptmenü und die verworfene Warnung. Beide korrigierten Varianten wurden mit simulierten API-Antworten geprüft. Der Test umfasste HTTP 404, Offlinebetrieb, ein ungültiges lokales Paket, einen fehlenden Update-Dienst, einen Modulkonflikt, einen installierbaren Status und eine erfolgreiche Folgeprüfung. Die Navigation wurde bei 320, 390, 820, 1024 und 1348 Pixel Breite aus Aktualisierung, Einstellungen, Änderungsprotokoll, Diagnose und Benutzerverwaltung geprüft. Es wurde kein Installationsauftrag ausgelöst. Die Backend- und PostgreSQL-Integrationssuite wurde nicht ausgeführt. Die bisherigen Protokolle unter docs/verification gelten nur für den jeweils darin angegebenen Stand.
