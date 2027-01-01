# Diagnose im Control Center

Die Diagnose zeigt gruppierte Fehler und Warnungen auf einer hellen Fläche. Die zuletzt aufgetretene Meldung steht oben. Ein Eintrag zeigt den Meldungstext, die Quelle und den Schweregrad. Wiederholungen tragen eine Anzahl. Der Pfeil öffnet die Details zum letzten Eintrag. Der Browser stellt die Uhrzeit in der lokalen Zeitzone dar. Auf sehr kleinen Bildschirmen ist die Uhrzeit in den Details zu finden.

Mit der Lupe öffnet sich die Suche. Das Symbol mit den beiden Reglern öffnet die Auswahl für die Anwendung. Beim Schließen der entsprechenden Leiste wird deren Auswahl aufgehoben. Unten schränken die Zähler die Ansicht auf Fehler oder Warnungen ein. Die Zahlen beziehen sich auf alle passenden Einzelereignisse im aktuellen Protokollausschnitt. Mehrfach gemeldete Ereignisse bleiben in einer Zeile zusammengefasst. „Alle Meldungen“ öffnet die ausführliche Ansicht. „Zur Diagnose“ wechselt zurück. Das separate Live-Terminal bleibt unverändert.

Der grüne Hinweis „Keine Auffälligkeiten“ erscheint nur, wenn der geladene Ausschnitt Daten enthält und darin keine Fehler oder Warnungen vorliegen. Eine leere Antwort, eine unterbrochene Verbindung und eine Suche ohne Treffer haben eigene Anzeigen. Während des Lesens bleibt die Darstellung stehen. Das Aktualisierungssymbol führt zurück zur neuesten Meldung.

Die Änderungen sind für main und x vorgesehen. Der Server, seine Schnittstellen, die Speicherung und die Zugriffsregeln bleiben unverändert. Die geänderten Frontenddateien wurden mit den vorhandenen Werkzeugen aus x getestet.

## Prüfung

Die geänderten Dateien des Frontends stimmen in main, x und der vorbereiteten Aktualisierung für die BoCo-Installation mit x DEV29 überein. Alle drei Varianten bestanden je 32 Frontendtests, die Frontend-Typprüfung und den Vite-Build. Die bereitgestellten Frontenddateien wurden in jeder Variante anhand der zugehörigen Versions- und Prüfsummendaten geprüft. Der lokale Auftrag für die DEV29-Oberfläche lehnt eine abweichende Ausgangsoberfläche ab.

Die Browserprüfung mit Beispieldaten umfasste neun Bildschirmbreiten zwischen 320 und 1366 Pixeln. Geprüft wurden Gruppierung, Filter, Suche, Vergrößern, Detailanzeige, Wechsel zur Protokollansicht, eine leere Antwort, Ereignisse mit ausgeblendetem Text, HTTP-Fehler, fehlende Berechtigung und eine unterbrochene Verbindung. Außerdem wurden der Abgleich der beiden Entwicklungszweige, die Portierung und die Herkunftsreferenz geprüft. Die TypeScript-Prüfung meldete keine Compilerfehler in den konfigurierten Projekten. Bestehende explizite any-Typen in anderen Bereichen bleiben bestehen.

Die Änderung betrifft die Oberfläche. Die vollständige Backend-Integration, der Docker-Build auf BoCo und ein Live-Wechsel wurden nicht durchgeführt. Das auf BoCo verwendete Netzwerkmodul DEV.18 hat eine feste Freigabe für DEV29. Für dieses System ist deshalb die separate Aktualisierung für DEV29 vorgesehen. Für einen Wechsel auf DEV31 sind die Modulfreigaben gesondert zu prüfen.
