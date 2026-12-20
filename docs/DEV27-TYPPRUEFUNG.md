# Bonni Core x DEV27 – Typprüfung und Redundanz

Stand 11. Dezember 2026. DEV27 führt die erweiterte Typprüfung mit dem DEV26-Stand der StüberlApp-x-Anbindung zusammen. Das Archiv enthält die lokalen Git-Zweige `main` und `x`.

## Typisierung

Die strikte Typprüfung erfasst alle 442 TypeScript-Dateien einschließlich Typdeklarationen unter den fünf aktiven Quellwurzeln. Sie meldet dort keine Compilerfehler und findet kein `@ts-nocheck`. Der eigenständige Befehl `npm run typecheck` baut die benötigten lokalen Pakete und generiert den Prisma-Client. Der Seed wird separat mitgeprüft.

| Aktive Quelle | Explizite `any` | JavaScript-Dateien |
| --- | ---: | ---: |
| Fachbackend | 528 | 14 |
| HTTP-Transport | 7 | 0 |
| Oberfläche | 0 | 191 |
| API und Verträge | 0 | 0 |
| Gesamt | 535 | 205 |

Die JavaScript-Dateien laufen außerhalb der strikten JavaScript-Prüfung. Das Inventar in `docs/verification/type-audit.json` nennt die betroffenen Dateien und zusätzlich die vom Compiler als `any` aufgelösten Deklarationen. Historische Kopien, gebündelte Fremdsoftware und die separaten Betriebs- und Installationsskripte liegen außerhalb dieser Inventur. Deshalb ist die vollständige Typisierung des Projekts weiterhin offen.

Zusammengehörige Typen für Aufbewahrungsentscheidungen und Medienquittungen wurden in beiden Zweigen ergänzt. In x prüft der HTTP-Transport zusätzlich die Formen von Handlern und Fehlerstatus. Nach der Umstellung auf das Journal unerreichbare, direkte Schreibpfade zur Ersatzdatenbank wurden entfernt.

## Tests

- **x** hat 33 API- und Vertragstests, 14 PostgreSQL-Journaltests, 22 Frontendtests und 69 Backendregressionen bestanden. Der Gesamtcheck umfasst zusätzlich HTTP, Chromium, Rollen und Rechte, Betrieb mit zwei Testdatenbanken, Herkunftsprüfung und Git-Abgleich mit `main`.
- **main** hat 59 Backendregressionen, 14 PostgreSQL-Journaltests und 22 Frontendtests bestanden. Backend und Frontend wurden gebaut und typgeprüft.
- Die Vorbereitung eines bestehenden Testdatenbestands hat alle 87 Core-Geschäftstabellen unverändert gelassen. Die Tabelleninhalte stimmen zwischen primärer und redundanter Testdatenbank überein. BoCo und produktive Datenbanken wurden nicht verwendet.

- Der separat installierte Modulstand StüberlApp-x DEV3 bestand Anmeldung, Wareneingang, Bestellung, Wiederholungsbuchung und Neustart. Der Bestand blieb auf beiden Seiten bei 8. Alle 87 Core- und 249 Stüberl-Geschäftstabellen waren zeilengleich.

Die aktuellen Einzelprotokolle stehen unter `docs/verification/dev27`. Die maschinenlesbaren Core-Integrationsergebnisse liegen unter `docs/verification`.

## Abhängigkeiten

`npm audit --omit=dev` meldet vier Paketmeldungen mit hohem Schweregrad. Sie gehen auf zwei veröffentlichte Hinweise in der Prisma-Konfigurationskette zurück. Der Audit mit Entwicklungsabhängigkeiten meldet zudem Pakete aus der Frontend-Test- und Build-Kette. Die dort gemeldete kritische Einstufung betrifft `happy-dom` 18.0.1, das als Testabhängigkeit eingetragen ist. Die Paketmeldungen belegen die betroffenen Versionen. Eine Erreichbarkeit über eine konkrete Bonni-Core-Installation wurde dabei nicht untersucht. npm schlägt für diese Abhängigkeiten Hauptversionswechsel vor. Die getesteten Paketversionen wurden für DEV27 beibehalten.

[Hinweis zu deepmerge-ts](https://github.com/advisories/GHSA-ggr8-5vv4-36mx) · [Hinweis zu Effect](https://github.com/advisories/GHSA-7589-6fvf-x4pw) · [Hinweis zu happy-dom](https://github.com/advisories/GHSA-37j7-fg3j-429f)
