# Bonni Core: native NFC- und Anwesenheitsmigration

Lokale Abnahme vom 25. Dezember 2026. Dieser Arbeitsstand migriert elf
bestehende Fachoperationen: NFC-Verwaltung (3), Anwesenheitsverwaltung (6)
und die lesende Anwesenheits-Bridge (2). Die beiden bisherigen Fachrouter
sind entfernt; dieselben Domänendienste bleiben zuständig.

Die gemeinsame Zod-Vertragsquelle versorgt native DTOs, Antwortprüfung,
OpenAPI/Swagger und additive SDK-Methoden. Vorhandene URLs, lokale Aliase,
Rollen, Fehlerformen, HTTP-200-Schreibantworten und ignorierte Widerrufs-Bodies
bleiben erhalten. Die Autorisierung verwendet für bekannte native Routen die
von Fastify erkannten Routenvorlagen. Kodierte statische URL-Teile umgehen
dadurch weder Manager- noch Administratorrechte.

| Prüfung | Aktueller Beleg |
| --- | --- |
| Vollbuild, anschließender Backendbuild nach Ingresskorrektur, Workspace-Typprüfung | Bestanden; entsprechende `native-*.log` |
| Gezielte NFC-/Presence-/SDK-Fälle | 7 / 9 / 7 bestanden, keine Skips |
| Gesamte Core-Units | 665 Fälle: 664 bestanden, ein bestehender AF_UNIX-Skip, null Fehler |
| Mirrorjournal / Frontend | 15/15 und 337/337 bestanden |
| Backendregressionen | 70/70 bestanden |
| Echte HTTP-/Browser-Abnahme | 284 Schritte, davon 153 neu und 29 mit kodierten URL-Teilen |
| Rechte / Notlaufverwaltung | 65 / 14 bestanden |
| Ursprüngliche Ressourcen | 451 Backendquellen und 1.237 erforderliche Ressourcen zugeordnet; acht ausdrücklich geprüfte historische Routerablösungen insgesamt |
| Dateierhalt gegenüber dem Restorecheckpoint | 418 Frontenddateien, 1.727 Originalreferenzdateien, 31 Prismadateien, Lockdatei und beide NFC-/Presence-Domänendienste bytegleich |
| Isolierter Typaudit | Exit 0, vollständige TS-Quellabdeckung, null Backenddiagnosen; 564 explizite `any`, weiterhin `fullyTyped=false` |

`result.json` und `type-audit.json` halten den abschließenden Typaudit mit seinen
konkreten Grenzen fest. Typprüfung und TS-Quellabdeckung sind keine Behauptung,
dass sämtliche expliziten `any` bereits entfernt sind.

Die vollständige Integration verwendet separat signierte temporäre
Testdistributionen, neue PostgreSQL-Testdatenbanken und echte Core-Anmeldungen.
Geprüft sind unter anderem Audit-/Registrierungsrollback, Anwesenheits-CAS,
Code- und Bridge-Widerruf, Bridge-Scope und bestehendes Rate-Limit, Aliasrechte,
HEAD, Groß-/Kleinschreibung und abschließender Slash. Im Notlauf bleiben
Administratoranmeldung und begrenzte Reparaturverwaltung erreichbar; normale
NFC-/Anwesenheits-Fachschreibwege verweigern weiterhin mit 405 vor Auth und DTO.
Die Origin-Prüfung bleibt vorgeschaltet. Es wurden keine Produktionsdaten verwendet.

## Reproduktion

Im mitgelieferten Gitstand auf Node 24, aus dem Repositoryverzeichnis:

    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm ci
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run build
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run typecheck:workspaces
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run test:integration
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm test
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run verify:port
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run types:audit
    node tools/inventory-native-migration.ts
    python docs/verification/native-nfc-presence-20261225/verify-preservation.py

Die beiden offiziellen Opt-out-Variablen deaktivieren Scarf-Telemetrie; der
Prisma-Checkpoint bleibt ebenfalls deaktiviert. PostgreSQL-/Prisma- und
Chromium-Laufzeitabhängigkeiten müssen entsprechend der Testwerkzeuge vorhanden
sein. Der vorhandene AF_UNIX-Skip wird durch diese Befehle nicht ersetzt oder
auf weitere Fälle ausgeweitet.

## Herkunft und offene Grenzen

Der frühere Restorecheckpoint `097b85d44ff14becb792b4addf5edc69eddb9c30`
wurde aus seinem geprüften gespeicherten Arbeitsstand wiederhergestellt.
Sein Quellbaum `20c56e423b995506125a9f6b8232fc653e6a2041` ist exakt erhalten;
der lokale Importcommit heißt `ea24cd39a987d8dfb759d179c446a9f8f19ecdd1`.
Er ist ausdrücklich kein Ersatznachweis für die fehlenden ursprünglichen
Commitobjekte. Den abschließenden neuen Commit nennt das äußere `CHECKPOINT.json`.

`verify:baseline` und `sync:check` enden weiterhin mit Exit 1: historische
Gitobjekte beziehungsweise die damals geprüfte lokale main-Historie fehlen.
Die Prüfer wurden weder gelockert noch mit fingierter Herkunft zufrieden
gestellt. Der separate Bytevergleich und die aktuelle Portzuordnung sind
zusätzliche Nachweise und ersetzen diese beiden historischen Gates nicht.

Das aktuelle statische Inventar zählt 515 aktive Backend-TS-Quellen,
336 verbleibende Adapterdeklarationen in 56 Dateien und 70 native Deklarationen
einschließlich Controller-Dekoratoren. Das ist keine expandierte Endpointzählung
und kein vollständiger Fertiggrad. Benutzer-, Profil-, Rechte-, Auth-, Storage-
und weitere Systemdomänen sowie die gemeinsame Middleware sind noch nicht
vollständig nativ. Die separat belegte vollständige Datenbank-Restorerunde
wurde hier nicht erneut durchgeführt. Linux-/Windows-/Docker-/Control-Plane-
Betriebsabnahme, externe Add-on-Isolation und vollständige Releasekombinationen
bleiben offen. Kein Push, keine Produktionssignatur, Installation oder Veröffentlichung.

Frühere Prüfdateien im Hauptverzeichnis behalten ihren damaligen Stand.
Die aktuelle gemeinsame Abnahme steht ausschließlich in diesem Unterordner,
mit System- und Unit-Phasen getrennt dokumentiert.
