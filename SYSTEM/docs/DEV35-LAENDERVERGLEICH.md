# Ländervergleich einrichten

Für Bonni Core x DEV35 oder den aktualisierten regulären Core mit Serververwaltung DEV.23. Für x das Installationspaket **Core-x-DEV35** auswählen.

1. **Serververwaltung → Schutz** öffnen und unter **Ländervergleich** auf **Einrichten** klicken. Die Funktion erfordert zusätzlich zur Administration das Bonni-Profil **root**. Auf dem PC braucht der Core selbst keine Systemrechte als root.
2. Quelle und Hinweise prüfen. Mit **Länderdaten laden** den einmaligen Abruf von [DB-IP Country Lite](https://db-ip.com/db/download/ip-to-country-lite) bestätigen. Der Anbieter sieht beim Abruf die Verbindungsadresse der Installation. Bonni übermittelt keine IP-Adressen von Besuchern zur Zuordnung.
3. Bonni prüft die Datei und verwendet sie direkt. Nach fünf erfolgreichen Beobachtungen beginnt der Vergleich. Die Länderdatei bleibt über einen Neustart erhalten. Der Lernstand und die zeitlich begrenzten Anmeldezähler beginnen pro Prozess von vorn.
4. Über **Verwalten** lässt sich eine neue Ausgabe laden. Ab dem nächsten Kalendermonat erscheint ein Hinweis. Der Download startet nur nach Bestätigung. Bei einem Fehler läuft die gültige Ausgabe weiter. **Länderdaten entfernen** löscht die von Bonni verwaltete Datei und den aktuellen Ländervergleich. Der allgemeine Anmeldeschutz bleibt aktiv. Vorhandene Anmeldepausen laufen regulär aus.

Wer bereits eine eigene Datei über `BONNI_COUNTRY_CSV` eingebunden hat, behält die Kontrolle darüber. Diese Konfiguration hat Vorrang. Bonni verändert oder entfernt die Datei nicht. Das automatische Laden beim Start liest nur die lokale Datei. Der Ländervergleich erfordert eine verlässlich übergebene Client-IP. In rein lokalen Netzen, hinter unpassend eingerichteten Weiterleitungen oder bei VPN kann die Zuordnung fehlen oder abweichen.

## Betrieb und Prüfung

Der Core stellt die Verwaltung nur dem Modul `addon.bonni-network` bereit. Der Download nutzt eine feste HTTPS-Adresse ohne Weiterleitungen, zunächst für den aktuellen Monat und bei fehlender Ausgabe für den Vormonat. Geprüft werden Größen, Kompression, Adressbereiche, Überlappungen und Mindestumfang. Bonni ersetzt die Datei erst nach der Prüfung und aktiviert sie im laufenden Prozess. Die Datei liegt unter `system/country-protection/dbip-country-lite.csv.gz` im persistenten Core-Verzeichnis. Das Änderungsdatum dient als Ausgabemonat. Bei mehreren Backend-Prozessen lesen andere Prozesse die Änderung nach ihrem Neustart. Keine Datenbankmigration. Die Datei ist nicht mitgeliefert.

Datenquelle [IP Geolocation by DB-IP](https://db-ip.com) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Die Länderzuordnung ist eine Schätzung. Die lokalen Tests verwenden simulierte Antworten und künstliche Adressbereiche. Ein Abruf vom Anbieter und der Betrieb an einem echten Anschluss wurden hier nicht bestätigt.
