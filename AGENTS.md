# Bonni Core – veröffentlichter Quellstand

Mario hat am 1. Januar 2027 festgelegt: Nach einer ausdrücklich freigegebenen und erfolgreich abgeschlossenen Core-Veröffentlichung wird derselbe veröffentlichte Quellstand automatisch auf `main` unter `SYSTEM/` übernommen. Die neue Architektur bleibt erhalten, insbesondere `SYSTEM/apps/` und `SYSTEM/packages/`. `x` dient weiterhin der Vorbereitung und dem unveränderlich geprüften Bau. Die frühere Aufteilung `main = alter Express-Core` und `x = zusätzlicher Core` ist damit für `main` abgelöst.

- Änderungen am eigentlichen Core werden in dessen Entwicklungsquelle vorbereitet, geprüft und ausdrücklich zur Veröffentlichung freigegeben. Keine neue Core-, App- oder Add-on-Veröffentlichung allein aufgrund eines Verwaltungsauftrags.
- `SYSTEM/` auf `main` ist eine unveränderte Projektion des freigegebenen Quellcommits. Bearbeite diesen Unterbaum nicht separat; automatische Übernahme prüft seinen letzten bestätigten Git-Tree.
- Root-`.github/` enthält die Verwaltungsabläufe. Kopiere Workflows aus `SYSTEM/.github/` nicht automatisch hierher. Root-Verwaltung und persönliche Löschungen außerhalb von `SYSTEM` bleiben erhalten.
- `README.md` erhält bei erfolgreicher Übernahme automatisch Produktname, Kurzbeschreibung, Suchbegriffe, tatsächlichen Veröffentlichungsstand, Änderungstext und Verweise. Die gemeinsame Grundlage ist Abschnitt 13 des Bauplans. Die freigegebene Kurzbeschreibung steht in `.github/main-publication-product.json`.
- Ausführliche Versionshinweise und technische Dokumentation bleiben in der freigegebenen Quelle erhalten. Eine automatisch erzeugte Kurzbeschreibung ersetzt diese Gesamtfassungen nicht. Interne Entwicklungsstände und Ziele dürfen nicht als produktiv verfügbare Funktionen dargestellt werden.
- Bestehende veröffentlichte Schnittstellen, Rechte-, Identitäts-, Mandanten-, Datenschutz- und Signaturprüfungen bleiben erhalten. Neue Schnittstellenversionen werden parallel und kompatibel eingeführt; unveränderte bisherige Verbraucher bleiben Teil der Prüfung.
- Historische Herkunftsdateien unter `SYSTEM/migration/typescript/` bleiben unverändert. Dokumentierte historische Prüfstände werden nicht ohne tatsächlichen Nachweis vorgerückt.
- Ein Übernahmekonflikt stoppt ausschließlich die Übernahme nach `main`. Weder Release noch Tag werden neu gebaut, überschrieben oder erneut signiert. Wiederanlauf erfolgt mit demselben erfolgreichen Veröffentlichungslauf.

Die historischen Regeln innerhalb einer ausgelieferten Quelle bleiben zur Herkunft lesbar. Die ausdrücklichen aktuellen Festlegungen dieses Root-Dokuments gelten für Rolle, Veröffentlichung und Verzeichnisaufbau dieses Repositorys. Details: [Veröffentlichungsablauf](docs/VEROEFFENTLICHUNG.md).
