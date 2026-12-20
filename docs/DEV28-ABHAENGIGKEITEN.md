# Bonni Core x DEV28 – Sicherheitsupdates der Abhängigkeiten

Stand 11. Dezember 2026. DEV28 aktualisiert die betroffenen Abhängigkeiten in `x` und `main`.

| Bereich | Korrektur |
| --- | --- |
| Prisma-Konfiguration | Aktualisierte Unterabhängigkeiten `deepmerge-ts` 8.0.0 und `effect` 3.22.6 über einen Override, der auf `@prisma/config` 6.19.3 begrenzt ist. |
| Frontend-Tests | `happy-dom` 21.0.4. |
| Frontend-Build und Entwicklungsserver | Vite 7.3.8 mit esbuild 0.28.2. |
| Zusätzliche Meldungen in `main` | Aktualisierte Express-Unterabhängigkeiten sowie `ws`, `zod` und betroffene Pakete der Frontend-Buildkette innerhalb der bestehenden Versionsbereiche. |

Die Prisma-CLI, der generierte Client und der PostgreSQL-Adapter bleiben bei 6.19.3. Die Korrektur betrifft die beiden gemeldeten Unterabhängigkeiten der CLI. Für Prisma 6 selbst endete der Herstellersupport am 19. November 2026. Das Paket enthält keine fachliche Schemaänderung und keine Datenbankmigration. Der Frontend-Build in `main` benötigt bei Verwendung von Node 22 mindestens 22.12. X setzt am Workspace-Einstieg weiterhin Node 24 voraus.

[Prisma-Supportstatus](https://www.prisma.io/docs/versioning-and-support) · [Vite-Anforderungen](https://v7.vite.dev/guide/) · [DeepmergeTS-Hinweis](https://github.com/advisories/GHSA-ggr8-5vv4-36mx) · [Effect-Hinweis](https://github.com/advisories/GHSA-7589-6fvf-x4pw) · [Happy-DOM-Hinweis](https://github.com/advisories/GHSA-834v-8h66-3h79)

## Prüfung

| Lockdatei | npm-Audit einschließlich Entwicklungsabhängigkeiten | npm-Audit mit `--omit=dev` |
| --- | ---: | ---: |
| `x` | 0 Meldungen | 0 Meldungen |
| `main`, Backend | 0 Meldungen | 0 Meldungen |
| `main`, Frontend | 0 Meldungen | 0 Meldungen |

Die Zahlen geben den Stand der npm-Advisories zum Prüfzeitpunkt an. Die Audit-JSON-Dateien und Testprotokolle stehen unter `docs/verification/dev28`.

- `x` bestand Build, Typprüfung, 33 API- und Vertragstests, 14 PostgreSQL-Journaltests, 22 Frontendtests sowie 69 Backendregressionen. Die reale Core-Integration mit Chromium, Rollenprüfung und zwei isolierten PostgreSQL-Testdatenbanken bestand ebenfalls.
- `main` bestand Build, Typprüfung, 59 Backendregressionen, 14 PostgreSQL-Journaltests und 22 Frontendtests. Backend-Build, Schema- und Journalprüfungen sowie Frontend-Build, Typprüfung und Frontendtests liefen zusätzlich mit Node 22.24.0.
- Beim StüberlApp-x-Test waren 87 Core- und 249 Stüberl-Geschäftstabellen auf beiden Datenbanken zeilengleich. Nach Wiederholung derselben Bestellung und Neustart blieb der Bestand bei 8. Alle Datenbanktests liefen mit isolierten Testdaten.
