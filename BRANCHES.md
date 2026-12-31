# Bonni Core · parallele Entwicklung

## Varianten und Benennung

| Zweig | Technik | Entwicklungsname |
| --- | --- | --- |
| `main` | Bisheriger TypeScript-Core mit Express | Bisheriges Core-Versionsschema |
| `x` | TypeScript mit NestJS und Fastify, eigene Projektstruktur | `Bonni Core v0.1.24` (Kandidat mit DEV64-Schnittstellen) |

`x` ist der Git-Zweigname. `Bonni Core v0.1.24` übernimmt die geprüften Schnittstellen-Erweiterungen aus DEV64 auf Basis des veröffentlichten Core v0.1.23. Der bestehende historische main-Abgleich wird dadurch nicht vorgerückt.

## Getrennte App-Linien

| Core-Linie | StüberlApp-Linie | Anbindung |
| --- | --- | --- |
| Bisheriger Bonni Core | Reguläre TypeScript-StüberlApp und deren DEV-Stände | Bestehende Produktlinie |
| Bonni-Core-x | StüberlApp-x | Eigene x-Schnittstellen; StüberlApp-x ausschließlich für Bonni-Core-x |

Bonni-Core-x muss die Kompatibilität mit der bisherigen TS-StüberlApp nicht sicherstellen. Ihre regulären DEV-Stände begründen keine Anpassungen oder Kompatibilitätstests für Core-x. Die StüberlApp-x ist ausschließlich an Core-x angebunden. StüberlApp und Gourmet werden als eigenständige Pakete ausgeliefert. Die DEV-Nummern laufen pro Produkt unabhängig, es gibt keine Kopplung an die StüberlApp-DEV-Zählung.

## Verbindlicher Abgleich

Neue Funktionen und Korrekturen am bisherigen TypeScript-Core werden auch in x gepflegt. Das gilt für Fachverhalten, Datenmodelle, Berechtigungen und betroffene Oberflächen. In x erfolgt die Umsetzung passend für NestJS/Fastify. Schnittstellen werden für die jeweilige Produktlinie gepflegt; die reguläre TS-StüberlApp ist kein Kompatibilitätsziel für Core-x. Beide Varianten dürfen eigene interne Ordner, Framework-Komponenten und App-Verträge verwenden.

1. Änderung am bisherigen Core erfassen und den zugehörigen main-Commit festhalten.
2. Betroffene Module und Verträge in x bestimmen und die fachlich entsprechende Änderung implementieren. Falls ein erforderlicher Bereich noch nicht portiert ist, die Portierung oder Übernahme als offene Aufgabe erfassen und den Stand nicht als abgeglichen ausgeben.
3. Beide betroffenen Varianten prüfen; Abweichungen und noch offene Aufgaben dokumentieren.
4. In x `docs/typescript-sync.json` auf den zuletzt vollständig geprüften main-Commit aktualisieren und die übernommenen Änderungen mit Prüfung im Verlauf erfassen.
5. Versionen und Liefername auf den nächsten DEV-Stand setzen und die regulären Prüfungen ausführen.

In x vergleicht `npm run sync:check` den dokumentierten main-Commit mit dem vorhandenen lokalen main-Zweig. Noch nicht geprüfte Commits lassen den Gesamtcheck fehlschlagen. Das Werkzeug erkennt übergangene neue Commitstände; die fachliche Übertragung und Prüfung erfolgt im Entwicklungsauftrag. Uncommittete Änderungen und Änderungen außerhalb dieses Repositorys sind darin nicht enthalten und müssen vor einer Lieferung ausdrücklich abgeglichen werden.

Der aktuelle Portierungs- und Prüfstand steht in `docs/MIGRATION.md` auf x. Neue Änderungen werden weiterhin für beide Core-Linien geprüft und eingepflegt. Die Daten in `migration/typescript` bleiben eine unveränderte Herkunftsreferenz; aktuelle Änderungen werden im bisherigen Core und in den aktiven x-Modulen gepflegt.

## Schnittstellen in Folgeversionen

Die [verbindlichen Regeln zur Abwärtskompatibilität](AGENTS.md) gelten in beiden Linien für alle Produkte. Innerhalb einer Linie muss eine neuere Fassung des Core, einer App oder eines Add-ons die bisherigen Schnittstellenversionen weiter anbieten. Das gilt auch, wenn eine App zugleich Dienste für Add-ons bereitstellt und selbst Dienste anderer Pakete nutzt.

| Änderung | Erforderliche Prüfung |
| --- | --- |
| Neuer Anbieter, bisheriger Verbraucher | Alte Aufrufe mit unverändertem Verbraucher ausführen. Ergebnisse, Fehler und Rechte mit dem bisherigen Vertrag abgleichen. |
| Neuer Verbraucher, bisheriger Anbieter | Die gemeinsame Version nutzen. Bei fehlenden optionalen Funktionen muss der bisherige Ablauf weiter funktionieren. |
| Neue Schnittstellenversion | Bestehende und neue Version nebeneinander testen. Neue Referenz ergänzen und bisherige Referenzen behalten. |
| Fehlender oder unsicherer Pflichtdienst | Freigabe sperren und den Grund melden. Die laufende Fassung und gespeicherte Daten schützen. |

Die Prüfprotokolle nennen Anbieter, Verbraucher, verwendete Schnittstellenversion und Ergebnis. Eine höhere DEV-Nummer allein darf kein gemeinsames Update erfordern. Die Abgrenzung zwischen main und x bleibt bestehen. [Prüfung der Schnittstellen in x](docs/DEV64-SCHNITTSTELLEN.md).
