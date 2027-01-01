# Nachprüfung und Korrekturen zum x-Umbau

23.12.2026. Nur Korrekturen im bestehenden Entwicklungszweig; keine Installation.

1. StüberlApp: Eine im Leerlauf gestartete Invalidierung durfte ihre verspätete
   Antwort während einer neuen Bestellung anwenden. Antworten und gebündelte
   Wiederholungen werden nun bis zum Leerlauf zurückgestellt. Der React-/DOM-
   Regressionstest belegt das Verhalten vor/nach der Korrektur und prüft den
   Erhalt von Mitglied, Warenkorb und Darstellung sowie die spätere Aktualisierung.
   Layout, JSX, CSS, Menüs und Navigation wurden nicht verändert.
2. Kontor: Der belegte PDF-Broker wies Verbindungen vor Registrierung des
   Fehlerhandlers ab. Die Registrierung erfolgt jetzt vor jedem Ablehnungspfad.
   Ein deterministisch injizierter EPIPE-Fehler belegt das vorherige Fehlverhalten;
   mit der Korrektur bleibt der Broker aktiv und verarbeitet weitere Anfragen.
   Dieser Test ersetzt nicht die separate echte Container-/Socket-Prüfung.
3. Core: PDF-Shutdown liefert eine gemeinsam benutzte Promise und wartet auf
   Worker und Producer. Der Modul-Lader startet die Sperrung aller Fähigkeiten
   weiterhin synchron, wartet danach aber auf alle Abschaltungen. Fehler werden
   nach Abschluss mit festem Fehlercode gemeldet. Zwei neue Tests prüfen das
   Warten auf beide Ressourcen, wiederholte Aufrufe und Fehlerbehandlung.

Gezielte neue Tests und Workspace-Typprüfung bestanden. Vollständige Prüfungen
werden zusätzlich in den verknüpften GitHub-Entwürfen ausgeführt. Die Prüfläufe
sind dem jeweiligen Commit zuzuordnen; ältere erfolgreiche Läufe gelten nicht
als Nachweis dieses Korrekturstands.

Die übrigen offenen Bauplanpunkte (dauerhafte Bereichsrevisionen/Delta-Sync,
Outbox-Vereinheitlichung, Orphan-Cleanup und externe Add-on-Isolation) bleiben
offen. Diese Korrekturen erklären den gesamten Architekturumbau nicht für fertig.
