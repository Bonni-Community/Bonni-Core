# Kontor-Queue – Abschlussprüfung vom 24. Dezember 2026

Interner Entwicklungsstand; keine Veröffentlichung oder Produktivinstallation.

| Prüfung | Ergebnis |
| --- | --- |
| Vollbuild, aktuelle Backend-Codebuilds und Test-Typprüfung | bestanden |
| `npm test` mit separat signierter Testlaufzeit | 438 bestanden, 1 Unix-Socket-Skip; 15 Mirror-Tests und 337 Frontendtests bestanden |
| `npm run test:integration` | bestanden; 70 Backend-Regressionsfälle, echte HTTP-/PostgreSQL-/Chromium- und Rechte-/Mirror-Prüfung |
| Registered-Queue mit echtem PostgreSQL/Redis | 12 bestanden, 0 Skips |
| Additive SQL-Migration | bestanden; zweimalige Anwendung, Legacy-Insert, ACL-Erhalt und tatsächliches DDL-Locktimeout |
| Loader-Cleanup | 3 bestanden |
| `types:audit` | Exit 0; alle TS-Quellen erfasst, 0 konfigurierte Diagnosen; vorhandene `any` bleiben sichtbar |

`final-system` enthält die Schlussprotokolle der Core-Suiten. Historische
Berichte außerhalb dieses Verzeichnisses wurden wiederhergestellt.
`first-system` bewahrt den ersten Gesamtlauf: Eine dort noch vorhandene negative
Assertion zur fehlenden Registrierung stammte aus der Vorbereitungsstufe. Der
Schlusslauf prüft den ergänzten Vertrag einschließlich Verweigerung jeglicher
Arbeit bei deaktivierter Queue.

Geprüft sind Redis-Verlust, Neustart, echter SIGKILL, nicht gespeicherte private
Grants, Deduplizierung, Deskriptorkonflikte, Sitzungs-/Rollen-/Mandanten-/Quell-
widerruf, Abbruch und Abwarten beim Stop sowie Artefakt- und Commit-Replays.
Regressionen belegen begrenzte Wiederholungen bei
`KONTOR_CONCURRENT_MUTATION/409` und genau eine spätere CAS-Bindung eines während
einer alten Lease erneuerten Grants.

Der synthetische Fachprozessor wird durch einen Capture-Verbundlauf mit echtem
Kontor-Prozessor, Core-Sitzungen, privaten Grants und Kontor-Prisma-Transaktion
ergänzt. Dessen Bericht liegt im Capture-Checkout unter
`docs/verification/QUEUE-20261224.md`.

`verify:baseline` und `sync:check` scheitern an fehlenden historischen Git-
Commits; `verify:port` erwartet das alte Versionsmuster `0.1.22-x-DEV…` statt
`0.1.23`. Diese Ergebnisse wurden erhalten. Ein vollständig grünes
`npm run check` wird deshalb nicht behauptet.

`frontend-legacy-preservation.json` belegt bytegleiche Frontends und Referenz-
Quellen gegenüber den Ausgangsständen. Die Container-/Unix-Socket-/Agent-
Betriebsabnahme auf Linux bleibt getrennt; der Executor verweigert Unix-Socket-
Bindung mit `EPERM`.
