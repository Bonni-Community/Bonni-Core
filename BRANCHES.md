# Bonni Core · parallele Entwicklung

## Varianten und Benennung

| Zweig | Technik | Entwicklungsname |
| --- | --- | --- |
| `main` | Bisheriger TypeScript-Core mit Express | Bisheriges Core-Versionsschema |
| `x` | TypeScript mit NestJS und Fastify, eigene Projektstruktur | `Bonni Core v0.1.23` (Kandidat aus DEV57) |

`x` ist der Git-Zweigname. `Bonni Core v0.1.23` basiert auf `Bonni-Core-0.1.22-x-DEV57`; die Grundversion wurde für diese Veröffentlichung auf ausdrücklichen Benutzerwunsch erhöht. Paketversion und API-Versionsangabe sind 0.1.23. Der bestehende historische main-Abgleich wird dadurch nicht vorgerückt.

## Getrennte App-Linien

| Core-Linie | StüberlApp-Linie | Anbindung |
| --- | --- | --- |
| Bisheriger Bonni Core | Reguläre TypeScript-StüberlApp und deren DEV-Stände | Bestehende Produktlinie |
| Bonni-Core-x | Geplante StüberlApp-x | Eigene x-Schnittstellen; StüberlApp-x ausschließlich für Bonni-Core-x |

Bonni-Core-x muss die Kompatibilität mit der bisherigen TS-StüberlApp nicht sicherstellen. Ihre regulären DEV-Stände begründen keine Anpassungen oder Kompatibilitätstests für Core-x. Die eigene StüberlApp-x wird später ausschließlich an Core-x angebunden; ihre Implementierung wird mit diesem Core-Paket noch nicht geliefert. Die DEV-Nummern laufen pro Produkt unabhängig, es gibt keine Kopplung an die StüberlApp-DEV-Zählung.

## Verbindlicher Abgleich

Neue Funktionen und Korrekturen am bisherigen TypeScript-Core werden auch in x gepflegt. Das gilt für Fachverhalten, Datenmodelle, Berechtigungen und betroffene Oberflächen. In x erfolgt die Umsetzung passend für NestJS/Fastify. Schnittstellen werden für die jeweilige Produktlinie gepflegt; die reguläre TS-StüberlApp ist kein Kompatibilitätsziel für Core-x. Beide Varianten dürfen eigene interne Ordner, Framework-Komponenten und App-Verträge verwenden.

1. Änderung am bisherigen Core erfassen und den zugehörigen main-Commit festhalten.
2. Betroffene Module und Verträge in x bestimmen und die fachlich entsprechende Änderung implementieren. Falls ein erforderlicher Bereich noch nicht portiert ist, die Portierung oder Übernahme als offene Aufgabe erfassen und den Stand nicht als abgeglichen ausgeben.
3. Beide betroffenen Varianten prüfen; Abweichungen und noch offene Aufgaben dokumentieren.
4. In x `docs/typescript-sync.json` auf den zuletzt vollständig geprüften main-Commit aktualisieren und die übernommenen Änderungen mit Prüfung im Verlauf erfassen.
5. Versionen und Liefername auf den nächsten DEV-Stand setzen und die regulären Prüfungen ausführen.

In x vergleicht `npm run sync:check` den dokumentierten main-Commit mit dem vorhandenen lokalen main-Zweig. Noch nicht geprüfte Commits lassen den Gesamtcheck fehlschlagen. Das Werkzeug erkennt übergangene neue Commitstände; die fachliche Übertragung und Prüfung erfolgt im Entwicklungsauftrag. Uncommittete Änderungen und Änderungen außerhalb dieses Repositorys sind darin nicht enthalten und müssen vor einer Lieferung ausdrücklich abgeglichen werden.

Der aktuelle Portierungs- und Prüfstand steht in `docs/MIGRATION.md` auf x. Neue Änderungen werden weiterhin für beide Core-Linien geprüft und eingepflegt. Die Daten in `migration/typescript` bleiben eine unveränderte Herkunftsreferenz; aktuelle Änderungen werden im bisherigen Core und in den aktiven x-Modulen gepflegt.
