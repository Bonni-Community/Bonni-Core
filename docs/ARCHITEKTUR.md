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
