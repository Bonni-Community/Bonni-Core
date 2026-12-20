# Bonni Core 0.1.22-x-DEV29

## Systemübersicht im Control Center

Die Übersicht öffnet sich nach der Anmeldung über die Kachel „Control Center“. Die Navigation liegt ausschließlich oben. Die Tür meldet ab. Wenn der Messenger installiert ist, steht sein Symbol bei den Schnellzugriffen. Der Bereich „Network“ bleibt vom installierten Add-on abhängig.

Links zeigen drei Ringe CPU, Arbeitsspeicher und Speicherplatz. Die Ringe und „Details“ öffnen die Systemüberwachung. „Bericht exportieren“ lädt eine Textdatei mit dem aktuellen Messzeitpunkt und den angezeigten Systemwerten. Protokollinhalte werden dabei ausgelassen.

## Diagnose

Rechts läuft das Live-Protokoll von Bonni Core. Bei sichtbarer Seite werden die letzten verfügbaren Meldungen im Sekundentakt abgefragt. Der Server liefert einen begrenzten, bereinigten Ausschnitt mit höchstens 400 Zeilen. Die beiden Zähler beziehen sich auf die Fehler- und Warnstufen dieses Ausschnitts.

- Über die Zähler lassen sich ausschließlich Fehler oder Warnungen anzeigen. Erneutes Antippen zeigt wieder alle Meldungen.
- Die farbigen Begriffe blenden Meldungsarten aus oder ein. Über „Anwendung“ lässt sich eine App auswählen. Globale Systemmeldungen bleiben dabei sichtbar.
- Die Suche kombiniert mehrere Wörter. „Stüberl“ und „Stueberl“ werden gleich behandelt.
- Eine Zeile öffnet die Details. Beim Lesen, Zurückscrollen oder Markieren von Text bleibt die Ansicht stehen. „Neueste“ nimmt den laufenden Bildlauf wieder auf.
- Das Pfeilsymbol vergrößert die Diagnose. Escape verkleinert sie wieder. Die Filter bleiben erhalten.
- Bei einer unterbrochenen Verbindung wird der Zustand als unbekannt gekennzeichnet. Die Befehlszeile bleibt im eigenen Fenster.

## Status und Betrieb

Die Fußzeile zeigt die Instanz, das antwortende Backend, die Datenbank und die Anzahl aktiver Benutzer- und Administratorkonten. Terminal- und Dienstkonten sind ausgenommen. Die Betriebszeit gehört zum antwortenden Backend. Die Seite fragt den Admin-Endpunkt `/api/system/overview` alle 15 Sekunden sowie beim erneuten Anzeigen des Tabs ab. Schlägt die Abfrage fehl, verschwinden die grünen Statusanzeigen, und der Export wird gesperrt.

| Anzeige | Bedeutung |
| --- | --- |
| Normal aktiv · Reserve online | Das reguläre System ist ausgewählt. Die Reserve wurde erfolgreich geprüft. |
| Redundant aktiv | Die Antwort kommt vom Reserve-Backend oder der Lesezugriff erfolgt auf die redundante Datenbank. Beide Anzeigen sind unabhängig. |
| Normal + Redundant | Das System verwendet beide Schreibziele mit normaler Primärdatenbank. Die Reserve ist erreichbar und die Spiegelung meldet keinen offenen Rückstand. |
| Spiegel offline / Spiegelung offen | Mindestens eine Prüfung des Parallelbetriebs erfordert Aufmerksamkeit. |
| Lokal aktiv | Die Anfrage nutzt den lokalen Datenbankkontext. |
| JSON-Notlauf | Der Notfallspeicher meldet einen aktiven Notlauf. |
| Unbekannt | Eine belastbare Antwort fehlt oder das Routing hat sich während der Messung verändert. |

Die Anzeige ändert keine Routing-Einstellung. Ein erreichbares zweites Backend oder eine zweite Datenbank löst keine automatische Übernahme aus. Die Statuszeile ersetzt keinen Abgleich der Datenbestände. Die vorliegende Änderung erfordert keine neue Datenbankmigration und ändert weder Berechtigungen noch den Schreibpfad.

Der optionale Eintrag `BONNI_SYSTEM_NAME=BoCo` in der lokalen Konfiguration legt den kurzen Anzeigenamen fest. Ohne ihn erscheint der Hostname. Die Musterkonfiguration enthält den Eintrag. Bestehende Konfigurationen bleiben unberührt.

## Prüfung und Auslieferung

Die Änderungen liegen im Zweig `x` sowie im lokalen Zweig `main`. Der Abgleich ist in `docs/typescript-sync.json` dokumentiert. Die Herkunftsreferenz in `migration/typescript` bleibt unverändert.

Der Integrationstest verwendet ausschließlich temporäre Testdaten. Zwei PostgreSQL-Datenbanken prüfen Normalbetrieb, Reservebetrieb und Parallelbetrieb. Ein separater, lokal gestarteter Reserveprozess überprüft die Erkennung der beiden Backend-Rollen. Das normale Backend bleibt beim Start der Reserve aktiv. Es wird keine automatische Übernahme bei Ausfall behauptet. Chromium prüft Anmeldung, Live-Anzeige, Suche, Filter, Vergrößerung, Download, eine fehlgeschlagene Statusabfrage und die Anordnung der Schaltflächen bei 320, 390, 820, 1024 und 1348 Pixel Breite.

Die gesonderte Prüfung von `main` umfasst den Backend-Build, die Seed-Typprüfung, 53 Backendtests, die Frontend-Typprüfung, 26 Frontendtests, den Vite-Build und den Abgleich der ausgelieferten Frontend-Dateien. Der lokale Paketcache enthält Rollup 4.70.2. Für den Frontend-Build von `main` wurde deshalb die Werkzeugkette aus `x` mit gleicher Vite-Version 7.3.8 eingesetzt. Die in `main` festgeschriebene Version 4.60.0 war lokal nicht verfügbar. Die Abhängigkeiten und Lockdateien der bisherigen Produktlinie wurden nicht umgestellt.

Die Prüfnachweise stehen unter `docs/verification`. Die Lieferung ist ein Quellpaket einschließlich lokaler Git-Historie. Einrichtung und Build sind in der README beschrieben. Es wurde keine laufende Installation verändert.

### Prüfergebnis vom 12. Dezember 2026

`npm run check` wurde in `x` mit Node.js 24 erfolgreich abgeschlossen. Die Tests liefen auf dem Entwicklungsstand DEV29.

| Prüfgruppe | Bestanden |
| --- | ---: |
| Core-Tests | 33 |
| PostgreSQL-Spiegeljournal | 14 |
| Frontend | 26 |
| Backend-Regressionen | 69 |
| Summe | 142 |

Zusätzlich bestanden die Integrationsläufe mit temporärem PostgreSQL, zwei Backend-Prozessen, Chromium, den Rechte- und Anbindungsprüfungen und dem Abgleich von 87 Tabellen ohne Zurücksetzen der Daten. Die TypeScript-Prüfung aller fünf Arbeitsbereiche meldete keine Fehler. Die Bestandsprüfung erfasst weiterhin vorhandene JavaScript-Dateien und explizite `any`-Angaben. Die vollständige Typisierung des gesamten Altbestands ist damit weiterhin offen. Der Vite-Build weist auf die Größe des Hauptpakets hin.
