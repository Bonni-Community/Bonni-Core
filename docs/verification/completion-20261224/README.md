# Bonni Core – geprüfte Fortsetzung, 24. Dezember 2026

Ausgangscheckpoint: `d8d5128fa9ee1dd987661d87d76cf2985f6e7d53`.
Die neuen Quellcommits und Patchbasen stehen im begleitenden `CHECKPOINT.json`.
Keine Gesamtfertigmeldung des Bauplans und keine Release-/Installationsfreigabe.

## Umsetzung und tatsächlicher Umfang

Sechs Runtime-URLs einschließlich ihrer alten Aliase und beide Diagnose-POSTs
laufen über native Nest-Controller/Services mit echten Zod-Verträgen. Ihre alten
Handler sind entfernt. OpenAPI enthält nun 16 konkrete Operationen, das SDK 15
Methoden. Vorhandene Methoden, Fehlerformen, Rechte und Bodygrenzen bleiben
vergleichend geprüft. Details stehen in den beiden nativen Architekturberichten.

Die bereits dauerhaft eingestuften Finanznachrichten behalten unzugestellte
Nutzdaten auch nach 30 Tagen. Sieben Regressionen verwenden den tatsächlichen
Nachrichtenruntime und dessen Verschlüsselung mit einem persistenten Test-Port;
sie sind kein PostgreSQL-Prozessneustartnachweis. Temporäre TTL und endgültige
Ablehnung bleiben erhalten. Die gemeinsame Finanztransportengine bleibt offen.

Explizite Ops-/Domain-/App-Migrationsskripte verwenden eine Sekunde Lockbudget.
Drei echte PostgreSQL-Sperrpfade prüfen DDL bzw. App-Advisory-Lock, Rücknahme und
Retry ohne verlorene Daten. Das ist keine globale Expand-and-Contract-Abnahme.

Die vollständige Integration fand zudem einen bisherigen Brandingfehler:
Read-Konvergenz schrieb direkt auf die Reserve und erzeugte dort eigene
Journalpakete. Dadurch blockierte `DATABASE_MIRROR_DIVERGENT_WRITERS` nachfolgende
Account-/Session-/SecurityLog-Übertragung. Branding und sein Erfolgsaudit nutzen
jetzt ausschließlich das autoritative Core-Journal; die Reserve wird nur gelesen.
Unstimmige oder ältere Revisionen und JSON sowie Routingwechsel bleiben sichere
503-Fehler. Vorhandene Divergenzen werden nicht gelöscht oder überschrieben.
Die echte Zwei-Datenbank-Regression prüft gleiche Audit-IDs, leeres Reservejournal
und unverändert funktionsfähige weitere Spiegelung.

Der Browser-Umschalttest wartet auf eine neue Overview-Antwort für den gewünschten
Modus und den vollständigen grünen Status, statt ein schon zuvor vorhandenes
Label zu akzeptieren. Er verlangt vorher eine bestätigte Core-Spiegelung.
Begrenzte Fehlerdiagnosen enthalten keine Token oder Nutzdaten. Fehlgeschlagene
Zwischenläufe bleiben als Logs im Archiv; die letzte vollständige Integration
besteht. Produktfrontend, Darstellung und Aktualisierungscode wurden nicht geändert.

## Abschließende Prüfungen

| Prüfung | Ergebnis |
| --- | --- |
| Core `npm run build` | Exit 0, Backend/API/Verträge/SDK/OpenAPI/Frontend gebaut |
| Core `npm run typecheck:workspaces` | Exit 0 |
| Core `npm test` | 459 Fälle: 458 bestanden, 1 Unix-Socket-Skip; 15/15 Spiegelung; 337/337 Frontend |
| Core `npm run test:integration` | Exit 0: Bootstrap, 70/70 Backendregressionen, Browser/HTTP, drei Listener, 64 Rechte-/Verbundchecks und Spiegelvorbereitung |
| Vorhandene Geschäftstabellen | 90 geprüft; vorhandene Daten unverändert, Coretabellen beider Datenbanken gleich |
| Core `verify:port` | 451 Quellen, 1.237 benötigte Ressourcen, exakt drei explizite native Ablösungen |
| Negative Auslieferungsprüfungen | Fehlender Paritätsbeweis und fehlende normale Ressource werden abgewiesen; letzter gültiger Bericht bleibt erhalten |
| Core `types:audit` | Exit 0, keine konfigurierten Diagnosen; `fullyTyped:false`, 587 explizite `any` bleiben sichtbar |
| Capture Backendbuild und Typprüfung | Exit 0 |
| Capture Backendtests | 246 Fälle: 243 bestanden, 3 Unix-Socket-Skips; enthält alle 26 Cleanup-Regressionen |
| Capture Hosttests | 62 Fälle: 61 bestanden, 1 Unix-Socket-Skip |
| Capture Schnittstellenprüfung | Exit 0, DEV53 und native DEV54 getrennt; 5/5 native SDK-Verbrauchertests |

Die Core-Suites liefen in getrennten temporären, mit rein temporärem Publisher
signierten Testdistributionen. Start- und Fail-closed-Prüfungen bestehen;
Produktivschlüssel wurden nicht verwendet. Die Integration verwendet einen
wegwerfbaren lokalen PostgreSQL-Cluster und keine Produktionsdaten.

Die fünf ausgelassenen Fälle über die genannten Suites benötigen echte
Unix-Socket-Listener, die dieser Executor mit EPERM verbietet. Parsercontainer,
Netzlosigkeit, Ressourcenlimits und der echte Caddy-/Agent-Verbund sind dadurch
nicht abgenommen. Die Rechteprüfung enthält synthetische positive und negative
App-Handshakes; deren letzte negative Statusprobe ist kein Live-App-Status.

## Capture-Bereinigung und Bestandsschutz

Capture baut vollständige private Inventurgenerationen mit begrenzten Diskseiten
auf. Quarantäne und Purge brauchen zwei vorherige vollständige Negativnachweise
je Objekt. Fehler, unvollständige Inventuren und Crashjournal verhindern die
Wiederverwendung dieser Evidenz. Recovery nach Lock-Erwerb, Referenzwiederprüfung,
endliche Uhr, Restore-Konflikte, Neustart und eine 256er-Indexseitengrenze sind
geprüft. Schema, HTTP und Verschlüsselung bleiben erhalten.

Die Anwendung ist derzeit bewusst auf eine Datenaktion bzw. Metadatenbereinigung
je Lauf begrenzt. Mit dem 15-Minuten-Takt kann der Abbau großer Rückstände langsam
sein. Eine Generation kann mehrere Läufe brauchen. Core-/andere App-Ablagen sind
von diesem konkret registrierten Capture-Bereich nicht automatisch abgedeckt.
Weitere Einzelheiten: Capture `docs/verification/DOCUMENT-CLEANUP-20261224.md`.

`preservation.json` belegt 414 unveränderte Core-Frontenddateien und 1.727
unveränderte Herkunftsdateien gegenüber dem Ausgangscheckpoint.
`capture-preservation.json` belegt 242 unveränderte Capture-Frontenddateien und
626 unveränderte Dateien der DEV53-Referenz. Kompilierte Core-JavaScript-Assets
ändern sich durch die erweiterten gemeinsamen Verträge. Capture-Hostbundle und
kompiliertes Cleanup wurden aus den geprüften Quellen aktualisiert.

## Offene Gesamtgates

`verify:baseline` und `sync:check` scheitern weiterhin an den tatsächlich fehlenden
historischen Gitobjekten. Herkunft und Syncstand wurden nicht erfunden;
`npm run check` wird deshalb nicht insgesamt als grün bezeichnet.

Die aktuelle Abschlussmatrix nennt weitere echte Codelücken: dauerhafte
Realtime-Revisionen mit Snapshot-/Delta-Abgleich, generische Fremdcodeisolation,
gemeinsamer Finanztransport, allgemeine Storagebereinigung und weitere native
Fachdomänen/Verträge. Der AST-Snapshot zählt noch 367 Adapterdeklarationen in
60 Dateien, 505 aktive TS-Quellen und 27 native Controller-/Methodendeklarationen.
Die Laufzeitstatistik generierter Nest-Adapter ist kein Nachweis nativer Fachlogik.
Zusätzliche Linux-/Container-/Control-Plane-/Restore-/Lastabnahmen bleiben nötig.

Frühere Prüfberichte bleiben in ihren bisherigen Verzeichnissen erhalten.
Dieser Datensatz enthält neue Ergebnisse; er ersetzt keine historische Abnahme.
