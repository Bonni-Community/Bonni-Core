# PDF-Outbox – Prüfung vom 24. Dezember 2026

Ausgangscheckpoint: `a9cd85f`. Keine Veröffentlichung oder Produktivinstallation.

| Prüfung | Ergebnis |
| --- | --- |
| Vollbuild, aktuelle Backend-Codebuilds und Workspace-Typprüfung | bestanden |
| Core-Unit | 438 bestanden, 1 Unix-Socket-Skip |
| Core-Mirror / Frontend | 15 / 337 bestanden |
| Core-Gesamtintegration | bestanden; 70 Backend-Regressionsfälle sowie echte PostgreSQL-/HTTP-/Chromium-, Rechte-, Reserve-/Candidate- und Mirror-Prüfung |
| Neue Outbox-Abnahme | 11 bestanden, 0 Skips |
| Bisherige Registered-Queue-Abnahme | 12 bestanden, 0 Skips |
| Tatsächlicher Core/Kontor/Capture-Verbund | 7 bestanden, 0 Skips |

Die neue Abnahme verwendet echte PostgreSQL-/Redis-Prozesse in einer separat
signierten Testlaufzeit. Sie prüft atomaren Task-/Outbox-Commit und Rollback,
konkurrierende Wiederholung, Redis-Verlust, Lease/CAS, getrennte Retrybudgets,
Warnschwelle, 206 ältere Aufträge, SQL-Ausfall mit autonomer Wiederaufnahme,
Stop-Barriere sowie selektive und parallele Zustellung hinter mehr als 100
anderen Events. Die additive Migration wurde zweimal ausgeführt; alte Zeilen,
Insertformen und ACLs bleiben erhalten, Fremdzugriff wird verweigert und das
DDL-Lockbudget tatsächlich erzwungen.

`system` enthält die Schlussprotokolle der Core-Suiten. Frühere Root-Berichte
wurden auf ihren Ausgangsinhalt zurückgesetzt. Fehlgeschlagene Vorläufe bleiben
getrennt erhalten: Eine Migrationsfixture hatte den falschen Schemaeigentümer,
eine frühere Typprüfung erforderte eine explizit optionale Select-Parameter-
Annotation. Die jeweils endgültigen Protokolle belegen die Korrekturen.

`preservation.json` belegt unverändertes Frontend, Herkunftsreferenz, Verträge
und SDK. `shared-package.json` belegt die bytegleiche Paketdatei in Core und
Capture; keine vorhandene Abhängigkeitsversion wurde verändert.

Der verbundene Lauf verwendet echte Sitzungen, Rollen, gespeicherte private
Grants und getrennte Datenrechte. Er ersetzt nicht die Linux-Abnahme von
Container, Unix-Socket, Control Plane und Agent. Der Executor verweigert Unix-
Socket-Bindung mit `EPERM`; die Testverdrahtung und ihre Grenzen bleiben im
vorherigen Queue-Bericht beschrieben. Die bekannten historischen Git-/Versions-
Prüfer bleiben unverändert offen; ein grünes `npm run check` wird nicht behauptet.
