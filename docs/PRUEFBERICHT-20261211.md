# Bonni-Core-0.1.22-x-DEV23 · Prüfbericht

Stand: 11.12.2026. Der zusätzliche Zweig x enthält jetzt die auf NestJS/Fastify portierte Core-Laufzeit mit aktiver Backend-Fachlogik und bestehender Oberfläche. Die bisherige TypeScript-/Express-Variante bleibt als eigener Zweig erhalten. Auf BoCo wurde nichts installiert oder umgestellt.

## Ergebnis

| Prüfung | Ergebnis |
| --- | --- |
| Frische Installation aus eigener Sperrdatei | Erfolgreich |
| Backend einschließlich Prisma und Seed sowie API, Verträge und Frontend | Build erfolgreich |
| TypeScript-Prüfung der Anwendung, Tests und Werkzeuge | Erfolgreich |
| Vorhandene Backendtests | 69 bestanden, 0 fehlgeschlagen, 0 übersprungen |
| Frontendtests | 22 bestanden, 0 fehlgeschlagen, 0 übersprungen |
| Neue Transport-/Konfigurationstests | 12 bestanden, 0 fehlgeschlagen, 0 übersprungen |
| Zusätzlicher Gesamtdurchlauf | PostgreSQL, echte HTTP-Anfragen und Chromium erfolgreich |
| Nativer Nest-Modulgraph der Plattform | 346 Methoden-/Pfadkombinationen, 20 Domänencontroller, 21 Module |
| Quellzuordnung | Alle 451 ursprünglichen Backend-Quelldateien besitzen aktive Zielpfade |
| Laufzeitressourcen im Lieferstand | Alle 1239 benötigten Originaldateien sind mit ihren aktiven Zielpfaden in Git erfasst |
| Herkunftsreferenz | Alle 1727 Dateien mit passenden SHA-256-Prüfsummen |
| Laufzeitabhängigkeiten | Kein Express, kein platform-express und kein bisheriges cors-Paket installiert |

Damit bestehen 103 Einzeltests sowie der zusätzliche Gesamtdurchlauf. Der Transport enthält eigene typisierte Adapter für die vorhandenen funktionalen Fachcontroller. Nest und Fastify besitzen Listener, Modulgraph und Antwortauslieferung. Die alte Express-Anwendung wird nicht hinter einem Proxy weiterbetrieben.

## Geprüfte Abläufe

Der Gesamtdurchlauf prüft den isolierten Datenbank-Bootstrap und technischen Seed, echte Anmeldung und Rollenauflösung, Sitzungsauskunft und Sitzungssperre, Kontakte, Identitäten, persistente Personenerstellung, strikte Ablehnung von fremden Rollen-/Operatorfeldern sowie Einstellungen, Modulverwaltung, Übersicht, Sicherheitsübersicht, Backup-Liste und die Konfigurationsoberflächen von Jitsi, Web-Bridge und Matrix.

Die gebaute Oberfläche wird vom neuen Backend ausgeliefert. In echtem Chromium wurde ein synthetischer Administrator angemeldet; es traten keine ungefangenen Seitenfehler auf. Der separate Local-Zugang bleibt geschützt. Der Emergency-Zugang verweigert Schreibzugriffe mit HTTP 405. Der tatsächliche Programmeinstieg wurde auf eigenen Ports gestartet und kontrolliert per SIGTERM beendet.

Die Transporttests prüfen außerdem asynchrone Identitätskontexte, Parametervererbung, Guard-Reihenfolge, Origin/CORS, begrenzte JSON- und Chunked-Anfragen, ungültiges JSON, komprimierte JSON-Anfragen, Prototypfelder, rohe Bilddaten, Auth-Limits, fremde Forwarded-Header, statische Dateigrenzen und mehrere geschützte Cookies. Die vorhandenen Backendtests sichern die Rechte- und Transaktionslogik sowie deaktivierte beziehungsweise ersetzte Modulrouten ab.

Reguläre StüberlApp-Pakete ohne metadata.coreLine = "x" werden bei Kompatibilitätsprüfung und Laufzeitladen abgewiesen. Die eigene StüberlApp-x ist nicht Bestandteil dieser Lieferung.

## Nachweise

Die Dateien unter verification enthalten install.log, check.log, typecheck.log, backend-regressions.log, frontend-tests.log, transport-tests.log, integration-result.json, full-core-http-result.json, runtime-routes.json und porting-manifest.json. Der vollständige Gesamtcheck lief nach frischer Installation erfolgreich. Zusätzliche Abschlussprüfungen stehen in isolated-integration.log und final-sync.log. Der erwartete Fehlerjournaleintrag für absichtlich ungültiges JSON ist Teil des Negativtests und enthält keine eingereichten Kennwörter.

Beim Paketcheck wurden übernommene Git-Ignore-Regeln für verschachtelte storage- und dist-Verzeichnisse korrigiert und die benötigten Speicherhelfer sowie gebündelten Messenger-Dateien vollständig erfasst. Der Frontend-Build erzeugt und prüft einen aktuellen Versions-/Hashmarker für DEV23. Die endgültige Prüfung dieses Stands steht in packaging-integration.log und port-final.log. Eigene Lockdateien der Workspaces werden durch die gemeinsame Root-Sperrdatei ersetzt; Frontend-Build und Modul-Prisma-Assembly bleiben abgeleitete Bäume.

Die Integrationsprüfung nutzt zufällig erzeugte Testschlüssel, eine ausschließlich lokale temporäre PostgreSQL-Instanz und eigene Testkonfiguration. Geerbte Anwendungsvariablen und bestehende .env-Dateien werden für diese Prüfung nicht verwendet. Kontakte verwenden ausschließlich die eigens erzeugte contacts_test-Datenbank. Es wurden keine produktiven Konten, Datenbanken oder externen Dienste verändert.

## Praktische Grenzen

Geprüft wurde auf Linux x64 mit Node.js 24. Externe OIDC-/Matrix-/Jitsi-Verbindungen, reale Zahlungsanbieter, Hardware, native Windows-/ARM-Ausführung, ein BoCo-Container-Neubau und ein signierter produktiver Updatewechsel wurden nicht durchgeführt. Der Framework-Umbau überträgt den vorhandenen Core-Stand; er erweitert nicht automatisch den Funktionsumfang externer Dienste oder bereits vorher offener Integrationen.

main enthält weiterhin die ursprüngliche TS-Implementierung und gemeinsame Entwicklungsregeln. Neue fachliche Änderungen werden auch in x übernommen. Der aktuelle Entwicklungsname ist Bonni-Core-0.1.22-x-DEV23; die folgende Lieferung erhält die entsprechende nächste DEV-Nummer.
