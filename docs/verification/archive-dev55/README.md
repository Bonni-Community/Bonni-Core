# DEV55 – Abschlussprüfung vom 19.12.2026

| Prüfung | Ergebnis |
| --- | --- |
| Gesamtbuild und aktualisierter Frontendbuild | Bestanden |
| TypeScript für API, Frontend und Tests | Bestanden |
| Unit-Tests | 369 bestanden |
| Frontend-Tests | 316 bestanden |
| Mirror-Journal-Prüfung | Bestanden |
| HTTP und temporäres PostgreSQL | Bestanden; keine Produktionsdaten verwendet |
| Browser mit tatsächlichen React-Komponenten | Bestanden; Uploadantworten im Browser simuliert |
| Inventar | Bestanden |
| Typaudit | Bestanden; bestehende JavaScript-/any-Anteile bleiben dokumentiert |
| Herkunftsreferenz | Alle 1.727 Dateien stimmen bytegenau mit dem vorhandenen Baseline-Manifest überein |
| Git-Abgleich, vollständiges verify:baseline und verify:port | Offen: In dieser Quellenverteilung fehlen Git-Verlauf und main-Zweig; kein vollständiger Zweigabgleich behauptet |
| Produktionssignatur und Installation | Ausstehend |

Die Einzelprotokolle stehen hier sowie im übergeordneten Verzeichnis. Browserbilder und der Browserbericht liegen unter `browser/output`. Der tatsächliche HTTP-/Datenbanknachweis liegt unter `../rights-integrations-result.json` und `../integration-result.json`.

Die Dokumentenablage ist ein eigener, zunächst leerer Upload-Eingang. Dateien werden serverseitig dem angemeldeten Konto zugeordnet und einmal gespeichert. Erst mit dem ersten Upload entstehen die passenden automatisch benannten Kategorien und Jahresordner. Im Eingang funktionieren Dateiauswahl und Hineinziehen. In verwalteten Unterordnern bleiben Lesen, Download und Herauskopieren möglich; direktes Verändern bleibt gesperrt.

Es gelten weiterhin standardmäßig 25 MiB pro Datei und 5.000 registrierte Dateien pro Konto. Pro Ebene erscheinen höchstens sieben direkte Ordner; Dateien zählen nicht gegen diese Ordnergrenze.
