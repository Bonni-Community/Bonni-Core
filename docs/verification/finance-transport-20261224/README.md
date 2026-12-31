# Finanztransport – geprüfter Arbeitsstand vom 24.12.2026

Ausgangsbasis: `df884a6`. Die Nachweise gehören zur Fortsetzung des Core-Finanztransports mit `@bonni/outbox` und `FINANCE_SYNC`. Sie sind keine Freigabe zur Installation oder Veröffentlichung und bestätigen keinen abgeschlossenen Gesamtbauplan.

## Ergebnisse

| Prüfung | Ergebnis |
| --- | --- |
| Vollbuild, anschließender Backendbuild mit UTC-Defaults, Typecheck | bestanden |
| Backend-Unit | 479 bestanden, 1 Unix-Socket-Test umgebungsbedingt übersprungen |
| Spiegelungsregressionen | 15 bestanden |
| Frontend | 337 bestanden |
| Echter Finance-Verbund | 6 Szenarien plus Rahmen: 7/7 bestanden |
| SQL-Migration und erneuter Prisma-Push | 12/12 bestanden |
| Core-Gesamtintegration | 70 Backendregressionen, 55 HTTP-/Browserprüfungen, 64 Rechteprüfungen bestanden |
| Port-/Ressourcenprüfung | 451 Quellen und 1.237 ursprüngliche Runtime-Ressourcen zugeordnet |
| Quellvergleich | Frontend 414, eingefrorene TS-Referenz 1.727, Contracts 6 und SDK 4 Dateien bytegleich zur Ausgangsbasis |
| Typaudit | 582 explizite `any`; vollständig typisiert: nein |

Der Finance-Verbund verwendet getrennte echte Core-/Kontor-Datenbanken, getrennte eingeschränkte Runtime-Rollen und den unveränderten Kontor-Forderungshandler. Geprüft sind SIGKILL nach Zielcommit vor Core-ACK, übernommene Leasetokens und verspätete ACKs, verlorene ACK-Antworten, acht dauerhafte Versuche mit altem Retentionsdatum, Ursprungs-/Event-/Attemptbezug, begrenzter Backfill und echte SQL-Monitorausfälle mit Recovery. Das Ziel erzeugt eine Forderung mit Journal, Historie, Nebenbuch, Audit und Status-Outbox; keinen Zahlungseingang.

Die SQL-Proben prüfen außerdem Rechte, Rollback, alte und neue Writer, Spiegel-Replay, begrenzte Sperr-/Statementzeiten, drei Sessionzeitzonen und einen tatsächlichen zweiten Prisma-Push. Der anschließende echte Ops-Ledgerlauf bestätigt `applied: 0, skipped: 1`; die UTC-Defaults werden bereits vor diesem Lauf geprüft.

Die frische Core-Gesamtintegration wendet vier aktuelle Core-eigene Opsmigrationen über den unveränderten offiziellen Runner und Ledger auf Reserve und Primary an. Historische Cross-App-Brücken setzen eine andere Ausgangsstruktur voraus und sind kein Bestandteil dieses isolierten Kandidatensets. Schutzprüfungen und Datenrechte wurden nicht gelockert.

## Grenzen

Vor einem Update bestehender Installationen bleiben der vollständige Drain aller alten Core-Empfänger und der koordinierte Schema-/Mirror-Capture-Übergang mit geschützten Finanzschreibern und Reserveprüfung offen. Der Mirror-Test registriert die Journale nach Expand neu; er beweist keinen automatischen vorhandenen Upgradepfad. Weitere Grenzen stehen in `../../architecture/finance-outbox.md` und der Bauplan-Abnahmematrix. Der Hocket-Bewirtungsempfänger fehlt weiterhin im aktuellen Kontor.

Historische Herkunfts-/Syncprüfer benötigen weiterhin fehlende Git-Objekte; eine durchgehend grüne historische `check`-Kette wird nicht behauptet. Die ursprünglichen Top-Level-Prüfberichte wurden erhalten. `result.json` und die Dateien in diesem Verzeichnis enthalten die neuen Ergebnisse. Rohlogs sind im Arbeitsstandarchiv enthalten.
