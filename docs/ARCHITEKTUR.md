# Bonni Core x · NestJS/Fastify

Die eigene Projektstruktur besteht aus Programmeinstieg, Backend, Frontend, HTTP-Transport und gemeinsamen Verträgen. Das bisherige Backend ist vollständig in apps/backend aktiv. Die unveränderte Herkunftsreferenz bleibt separat erhalten.

## Laufzeit

| Baustein | Verantwortung |
| --- | --- |
| apps/api | Konfiguration im Projektstamm laden und vollständige Core-Laufzeit starten; App-Fabrik für Plattform, Local und Emergency |
| apps/backend | Vorhandene Fachcontroller, Services, Berechtigungen, Datenbereiche, Modulports und Betriebshelfer |
| packages/http | Fastify-Adapter, Nest-Modulgenerierung, Methodendeklarationen, begrenzte Parser, Antworten, Cookies und sichere statische Dateien |
| apps/frontend | Bestehende React-Oberfläche mit demselben Ursprung wie die API |
| packages/contracts | Version und gemeinsame transportunabhängige Datentypen |

Der HTTP-Baustein erzeugt für bekannte Routengruppen echte Nest-Module und Controller mit nativer Methoden-/Pfad-Metadatenregistrierung. Beim Plattformstart sind das 346 Methoden-/Pfadkombinationen, 20 Domänencontroller und 21 Nest-Module. Hinterlegte Guards, Validierung und Fachcontroller werden in ihrer Reihenfolge ausgeführt. Regex-Einstiege und später veröffentlichte App-Routen erreichen den abschließenden Nest-Dispatcher.

Die bestehenden funktionalen Controller werden über eigene typisierte Request-/Response-Adapter auf Fastify abgebildet. Der Adapter unterstützt die vom Core verwendeten Antwortformen einschließlich JSON, Binärdaten, Cookies, Dateien und asynchroner Fehlerweitergabe. Die Fachlogik bleibt an ihren Services und Prisma-Transaktionsgrenzen. Es gibt keine Express-Laufzeitabhängigkeit.

NestJS/Fastify wird entsprechend dem offiziellen Adaptermodell eingesetzt: https://docs.nestjs.com/techniques/performance. Die Modulgraphen werden dynamisch aufgebaut: https://docs.nestjs.com/fundamentals/dynamic-modules.

## Schutzregeln

Origin-Prüfung und IP-basierte Authentifizierungsbegrenzung laufen vor dem Lesen teurer Anfragekörper. Die vorhandenen unabhängigen Limits für Anmeldung, öffentliche Kunden-APIs und allgemeine JSON-Routen bleiben wirksam. Rohe Bilddaten bleiben Binärdaten. Chunked-Anfragen werden während des Lesens begrenzt; fehlerhaftes JSON wird ohne enthaltene Kennwörter zurückgegeben.

Die bisherigen Zod-Schemata, Feldfreigaben, Rechteprüfungen, verifizierten Anforderungsidentitäten und AsyncLocalStorage-Kontexte bleiben erhalten. Authentifizierung und Rollen werden aus dem Core aufgelöst. Die Backendtests prüfen insbesondere, dass Anfragen keine fremden Rollen oder Operatoren vorgeben können und widerrufene Ports nicht weiterverwendet werden.

Fastify Helmet übernimmt die Sicherheitsheader mit der bisherigen Core-Konfiguration. Der Transport respektiert die vorhandene Zahl vertrauenswürdiger Proxy-Hops; ungeprüfte Forwarded-Header umgehen die Auth-Limits nicht. Servergrenzen für Header, Anfragezeit, Keepalive und Anzahl von Anfragen bleiben erhalten.

Die Dateiantworten verhindern Verzeichniswechsel und das Entkommen über symbolische Links. Cookie-Antworten erhalten getrennte Pfade sowie HttpOnly, SameSite und Secure entsprechend den jeweiligen Core-Optionen. Mehrere Set-Cookie-Header werden ohne Verdopplung ausgeliefert.

## Daten und Lebenszyklus

Prisma-Assembly, Client-Erzeugung, isolierte Datenbankbereiche, technische Rollen und der Seed sind Bestandteil des Builds beziehungsweise der Einrichtung. Der vollständige Start öffnet getrennte Plattform- und Local-Oberflächen und übernimmt die bisherigen Hintergrundaufgaben und Shutdown-Wege.

Neue Core-Änderungen werden auch in x gepflegt. StüberlApp-x verwendet ausschließlich die x-Linie; reguläre TS-StüberlApp-Pakete werden für Core-x abgelehnt. Vorhandene Betriebshelfer externer Komponenten bleiben als solche erhalten; die aktive Core-HTTP-Laufzeit verwendet TypeScript mit NestJS/Fastify.

## Bauplan: vereinbarte Zielarchitektur (23.12.2026)

Dieser Abschnitt hält die vereinbarten Architekturentscheidungen fest. Er ist kein Nachweis ihrer vollständigen Implementierung oder des installierten Linux-Stands. Es werden ausschließlich Dokumentationsvorgaben ergänzt; Laufzeit, Versionen und historischer main-Abgleich bleiben unverändert.

### Bausteine und Zuständigkeiten

| Bereich | Vorgabe |
| --- | --- |
| Backend | TypeScript mit NestJS und Fastify |
| Repository-Aufteilung | Polyrepo: Core, Apps und Add-ons in getrennten Repositories; mehrere Workspaces innerhalb eines Repositorys sind zulässig |
| Datenverträge | Zod als verbindliche Quelle; gemeinsame Schemas und daraus abgeleitete TypeScript-Typen |
| API und SDK | OpenAPI/Swagger und HTTP-Client aus den Verträgen ableiten; versioniertes @bonni/sdk |
| Betrieb | Caddy sowie Control Plane mit Agent |
| Echtzeit | WebSockets für StüberlApp, zunächst Barkeeper |
| Hintergrundaufträge | Redis und BullMQ für KontorApp, zunächst PDF- und Belegverarbeitung; spätere Nutzung durch weitere Apps möglich |
| Diagnose | Winston mit bestehenden Bonni-Diagnosefunktionen |

### Verträge und Kompatibilität

Zod-Schemas werden direkt im gemeinsamen Vertragspaket bereitgestellt. Ein Rückweg Zod → OpenAPI → Zod ist keine verbindliche Quelle, da benutzerdefinierte Prüfungen und Transformationen dabei verloren gehen können. Ein- und Ausgabeverträge sind getrennt zu berücksichtigen.

Die bestehende eigene HTTP-Anbindung muss ausdrücklich mit Validierung und OpenAPI verbunden werden. Eine Paketinstallation allein gilt nicht als Umsetzung. Eingaben werden serverseitig geprüft; die vorgesehene Antwortvalidierung ist ausdrücklich einzurichten. Das SDK darf zusätzlich vor dem Versand prüfen, ersetzt aber keine Core-Prüfung.

CI prüft Vertragsgenerierung und Abwärtskompatibilität. Veröffentlichungen erfolgen kontrolliert mit festgelegten Versionen. Apps aktualisieren SDK-Abhängigkeiten bewusst; bestehende unterstützte x-App-Verträge dürfen nicht stillschweigend brechen. Dies erweitert nicht die Kompatibilität auf die reguläre Legacy-StüberlApp.

SDK und Dokumentation erteilen keine Rechte. Core prüft je Aufruf Identität, App-Berechtigungen und sichtbare Daten. Prozessisolation muss gesondert nachgewiesen werden; ein Guard oder eine Typdefinition isoliert keinen beliebigen App-Code.

### Barkeeper und WebSockets

WebSockets melden Änderungen wie neue Bestellungen, Zahlungsbestätigungen, Produktverfügbarkeit oder geänderte Bierdeckel. Buchungen und Zahlungen laufen weiterhin über die bestehende autorisierte HTTP-API.

Abonnements und Nachrichten sind nach Benutzer, App und erlaubtem Datenbereich zu begrenzen. Nach einem Verbindungsabbruch lädt die Oberfläche den aktuellen autorisierten Zustand neu; verpasste Ereignisse dürfen keine dauerhaft falsche Anzeige verursachen. Polling dient als Rückfall. Eine fehlende Echtzeitverbindung darf eine bereits gespeicherte Buchung nicht rückgängig machen.

Abnahmebeispiel: Gerät A bucht, während Gerät B offline ist. Nach Wiederverbindung zeigt B den aktuellen gespeicherten Stand ohne erneute Buchung.

### PDF- und Belegverarbeitung

PDF/OCR-Worker laufen als eigener Prozess mit begrenzter Parallelität, Speicherbedarf und Laufzeit. Große Belege dürfen die API und den Barkeeper nicht durch Arbeit im API-Prozess blockieren. Gemeinsame Host-Ressourcen bleiben bei der Kapazitätsplanung zu berücksichtigen.

Originale und fertige Dateien liegen dauerhaft in der Dateiablage. Auftrag, fachlicher Status, Ergebnisreferenz und stabiler Auftragsschlüssel liegen in PostgreSQL. Die Übergabe an BullMQ ist dauerhaft nachholbar, etwa über einen gemeinsam mit dem Auftrag gespeicherten Outbox-Eintrag. Nach Redis-Verlust müssen unerledigte Aufträge rekonstruiert werden können.

Jeder Verarbeitungsschritt muss wiederholbar sein, ohne doppelte Rechnungen, Buchungen oder widersprüchliche Ergebnisse zu erzeugen. Eine BullMQ-Job-ID allein ist kein dauerhafter fachlicher Doppelungsschutz. Wiederholungen, Zeitüberschreitungen und endgültig fehlgeschlagene Aufgaben werden sichtbar ausgewiesen.

Abnahmebeispiel: Ein Worker bricht nach dem Speichern einer PDF, aber vor der Bestätigung ab. Ein erneuter Versuch verwendet beziehungsweise vervollständigt dasselbe fachliche Ergebnis.

### Bestehende Finanzübergabe erhalten

Die PostgreSQL-Outbox/Inbox zwischen StüberlApp und KontorApp bleibt bestehen. Redis/BullMQ ersetzt diese Finanzübergabe nicht. Fachänderung und Outbox-Auftrag müssen gemeinsam gespeichert werden. Empfänger erkennen identische Wiederholungen an dauerhaft gespeicherten Schlüsseln; widersprüchliche Wiederholungen werden abgewiesen.

Beleg-, Forderungs-, Nachrichten- und Buchungsreferenzen sowie die fachliche Änderungshistorie bleiben dauerhaft nachvollziehbar. Winston unterstützt die Diagnose, ersetzt diese Nachweise aber nicht.

### Betriebsgrenzen und Ausfallverhalten

Polyrepo trennt Quellcode, Datenbankrollen begrenzen Datenzugriffe und eigene Prozesse begrenzen Ausfallauswirkungen. Keine dieser Maßnahmen ersetzt die jeweils anderen.

Der Tagesbetrieb bereits laufender Apps soll bei Ausfall der Control Plane weiterlaufen. Verwaltung und Updates dürfen deren ständige Erreichbarkeit nicht zum Erfordernis für jede Buchung machen. Lokale Autorisierungsprüfungen bleiben wirksam; Sicherheitsentscheidungen dürfen dabei nicht pauschal umgangen werden.

Winston bleibt zentraler Logger. Zusätzlich sind mindestens Warteschlangenlänge, fehlgeschlagene Aufträge, Alter des ältesten offenen Outbox-Eintrags und Verbindungsabbrüche zu beobachten. Diagnoseausgaben dürfen keine Zugangsdaten oder unnötigen Beleginhalte enthalten.

### Nachweis vor Fertigmeldung

Die neuen Zielbausteine gelten erst nach Implementierung und passenden Integrationsprüfungen als umgesetzt. Zu prüfen sind insbesondere Wiederanlauf nach Prozessabbruch, fehlendes Redis, unterbrochene WebSockets, doppelte Zustellung, unberechtigte Zugriffe und Ausfall der Control Plane. Aussagen zum produktiven Linux-Stand erfordern zusätzlich eine Prüfung der installierten Version und tatsächlich eingerichteten Rechte.
