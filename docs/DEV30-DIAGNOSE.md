# Diagnose auf der Systemübersicht

Die Ansicht „Nur Diagnose“ zeigt Fehler, kritische Meldungen und Warnungen. Im Live-Protokoll als INFO protokollierte HTTP-Antworten mit 4xx erscheinen als Warnung, mit 5xx als Fehler. Liegt zur selben Anfrage schon ein Fehler vor, wird die HTTP-Antwort diesem zugeordnet. „Alle Meldungen“ zeigt die einzelnen Einträge des aktuellen Ausschnitts in ihrer ursprünglichen Einstufung. Die vollständige Terminalansicht und die Speicherung bleiben unverändert.

Die Zähler beziehen sich auf die einzelnen Diagnoseereignisse der aktuellen Suche und App-Auswahl. Klick auf einen Zähler schränkt auf die jeweilige Stufe ein. Erneutes Anklicken zeigt beide Stufen. Die Auswahl einer bestimmten App schließt in „Nur Diagnose“ allgemeine Systemmeldungen aus. Der Pfeil zum Zurücksetzen stellt die Anfangsansicht wieder her.

Die jüngste Uhrzeit und die Anzahl gehören zur jeweiligen Gruppe. Der letzte Eintrag lässt sich aufklappen. Die Gruppierung beruht auf den sichtbaren Meldungsmerkmalen wie Quelle, Schweregrad, Text, Code und HTTP-Pfad. Bei ausgeblendeten Meldungstexten belegt eine Gruppe keine gemeinsame Ursache. Die Anzeige bezieht sich auf den zuletzt geladenen Ausschnitt von maximal 400 bereinigten Zeilen. Die Anzahl ist kein historischer Gesamtwert.

Diese Änderung für main (0.1.22) wurde auch für x (0.1.22-x-DEV30) umgesetzt. Die bereits auf BoCo korrigierten Abstände bleiben erhalten. Für main wurden die Frontend-Typprüfung, 32 Frontendtests, der Vite-Build und die Prüfung der bereitgestellten Frontenddateien mit den lokal vorhandenen Werkzeugen aus x erfolgreich ausgeführt.

## Prüfung von x

Die geänderten Frontenddateien stimmen in beiden Varianten überein. Für x liefen 32 Frontendtests, der TypeScript-Check, der Vite-Build, die Prüfung der bereitgestellten Frontenddateien, der Abgleich mit main sowie die Prüfungen der Herkunftsreferenz und der Portierung erfolgreich. Die Prüfung der konfigurierten TypeScript-Projekte meldete keine Compilerfehler. In vorhandenen Backend- und Transportdateien bleiben explizite any-Typen erhalten. Die vollständige Backend-Integration wurde für diese Oberflächenänderung nicht erneut ausgeführt.

Eine Browserprüfung mit Beispieldaten hat den Diagnosefilter bei Bildschirmbreiten von 320 bis 1366 Pixeln, das Gruppieren, die Suche, App-Auswahl, Schweregrad, Aufklappen, Vergrößern und die vollständige Protokollansicht abgedeckt. Geprüft wurden auch fehlende Berechtigung, ein Verbindungsfehler, ein leerer Ausschnitt, reine Routineabfragen und ein als INFO protokollierter HTTP-Fehler.

## Bestehende BoCo-Installation

Das Netzwerkmodul DEV.18 der aktuellen Installation ist auf Core x DEV29 festgelegt. Für diese Kombination gibt es die Oberflächenänderung separat als Aktualisierung für DEV29. Der Wechsel auf DEV30 erfordert eine dafür freigegebene Modulversion. Die Änderungen an der Anzeige erfordern keine Datenbankmigration.
