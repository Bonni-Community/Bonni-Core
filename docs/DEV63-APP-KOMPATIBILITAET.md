# Bonni Core x und Apps getrennt aktualisieren

Mit Bonni Core 0.1.22-x-DEV63 kann der Betreiber den Core allein aktualisieren. Kompatible Apps, Add-ons und Plugins behalten ihre Version und ihren Aktivierungszustand. Die DEV-Nummern der Produkte sind unabhängig. Diese ZIP enthält den Entwicklungsstand des Core. Sie enthält keine App-Updates und keine produktive Signatur.

## Was die Update-Seite zeigt

- **Unverändert** bedeutet, dass die aktive Fassung ihre benötigten Schnittstellen und Dienste nach der Vorprüfung weiter nutzen kann.
- **Bleibt deaktiviert** bedeutet, dass das Paket ausgeschaltet bleibt. Der Core prüft es vor einer späteren Aktivierung erneut. Ein deaktivierter Dienst kann keine Abhängigkeit einer aktiven App erfüllen.
- **Verhindert das Core-Update** bedeutet, dass eine aktive App fehlt, ihre installierte Fassung vom gefundenen Paket abweicht oder ein benötigter Dienst bzw. eine Schnittstelle fehlt. In diesem Fall bleibt der bisherige Stand bestehen. Die Update-Seite nennt das betroffene Paket und den Grund.

Deinstallierte Einträge blockieren das Update nicht. Kann der Core den Bestand nicht zuverlässig lesen, gibt er den Wechsel nicht frei.

## Wie der Wechsel abgesichert wird

Der Core prüft die installierten Pakete bei der Vorbereitung und vor Übergabe an den Installationsdienst erneut. Das gilt auch für bereits heruntergeladene Core-Pakete. Im Teststart prüft der neue Core seine eigenen Schnittstellen und lädt die aktiven Pakete. Beim Docker-Wechsel vergleicht der Runner die gemeldeten Module, Versionen und Ladezustände zusätzlich vor und nach der Umschaltung. Bei älteren Ausgangsständen ohne den dafür benötigten Statusendpunkt steht der erste Vergleich nur eingeschränkt zur Verfügung.

Bei einem lokalen Quellupdate sind nur die im Paket ausdrücklich verwalteten Komponenten enthalten. Ohne `--from-kontor` erzeugt das Werkzeug ein reines Core-Update. Eine gemeinsam ausgelieferte KontorApp wird gesondert angezeigt, auch bei einer Reparatur mit derselben Versionsnummer. Der Desktop-Installer übernimmt eigenständig installierte Pakete und Laufzeitdaten. Er unterbricht einen vorbereiteten Wechsel, wenn sich die zu übernehmenden Dateien zwischenzeitlich geändert haben.

Für getrennte Installationsverzeichnisse liest die Datenbankerstellung die Modelle der vorhandenen Apps aus deren Verzeichnis und schreibt das Ergebnis in den neuen Core. Zwei vorhandene Tabellen mit dem Migrationsstand werden bei der Datenbankeinrichtung berücksichtigt. Stimmen ihre Spalten nicht mit dem erwarteten Aufbau überein, bricht die Einrichtung ab. Die Prüfung auf drohenden Datenverlust bleibt aktiv.

## Regeln für die weitere Entwicklung

Schnittstellen werden getrennt von der Produktversion gepflegt. Bei Erweiterungen müssen die Aufrufe bisheriger Verbraucher weiter funktionieren. Wenn sich ein Aufruf grundlegend ändert, muss der Core den alten Aufruf parallel anbieten oder das Update für betroffene Installationen blockieren. Eine Anwendung sollte die tatsächlich benötigte Mindestversion, ihre Dienste über `dependsOn` und ihre Schnittstellen über `metadata.runtimeContract` angeben. Eine feste Höchstversion eignet sich nur für eine bekannte Grenze.

Für drei bereits ausgelieferte Pakete enthält die x-Linie 0.1.22 ab DEV63 eigene Kompatibilitätsprofile. Sie sind an den geprüften Versionsbereich und den Fingerabdruck der betreffenden Schnittstellendeklaration gebunden. Eine veränderte Deklaration erhält diese Ausnahme nicht automatisch. Die Profile ersetzen keine Prüfung von Signatur, Berechtigungen oder Dienstabhängigkeiten.

| Paket | Ursprüngliche Angabe | Prüfung in DEV63 |
| --- | --- | --- |
| WorksApp DEV56 | Genau Core x DEV38 | Laufzeit v2, Datenbankzugriff, Identität, Hub und die bisherigen Dienstaufrufe |
| RessortApp DEV4 | Mindestversion 0.1.22 | Die geprüfte x-Fassung kann die gleichnamige Entwicklungsreihe und ihre eigene Datendomäne nutzen |
| Serververwaltung DEV32 | 0.1.22 oder feste x-Stände | Die jeweils geprüfte Deklaration für die Anforderungsidentität bleibt verfügbar |

Andere Mindest- und Höchstversionen bleiben verbindlich. Die reguläre StüberlApp der alten Linie gehört nicht zur x-Linie. Ein künftig entfernter Dienst kann eine Anpassung am Core oder an der betroffenen App erforderlich machen.

## Prüfung vom 20. Dezember 2026

- Die [Manifestprüfung](verification/DEV63-Kompatibilitaetspruefung.json) erfasste elf unveränderte Pakete. Die höheren Zähler DEV100 und DEV.100 wurden mit dem Code von DEV63 simuliert. Sie stehen für eine Prüfung der Versionslogik und erlauben keine Aussage über künftigen Programmcode.
- In einer isolierten PostgreSQL-Umgebung lief der Wechsel von DEV62 auf DEV63 mit StüberlApp DEV41, KontorApp DEV137, Hub DEV10, Gourmet DEV37 und Bonni Helfer DEV4. Die Prüfsummen von 3.632 Paketdateien, die Einträge der Modulverwaltung und die geprüften Nutzdaten blieben erhalten. Ein neu geschriebener Zeitstempel im Gourmet-Index wurde beim Vergleich der Nutzdaten ausgeklammert. Die drei Oberflächen und sechs API-Abfragen waren erreichbar. Die geprüften Zugriffsverbote blieben wirksam.
- In einem weiteren PostgreSQL-Test starteten Hub, WorksApp, RessortApp und Serververwaltung. Die Zentrale der Serververwaltung und die Zeitübernahme aus Stüberl waren in dieser Umgebung nicht verbunden.
- HocketApp DEV29, S&B DEV31 und Capture DEV53 wurden separat mit simulierten Datenbankzugriffen und lokal bereitgestellten Bibliotheken geprüft. Die Dienste ließen sich aufrufen. Ein vollständiger Lagerbetrieb und die Erkennung echter Bilder waren nicht Teil dieses Tests.
- Die Prüfungen des Desktop-Wechsels nutzten temporäre ZIP-Pakete und simulierte Systemdienste. Die Tests des Docker-Runners verwendeten simulierte Statusantworten. Es gab keinen Live-Wechsel auf BoCo.

Für künftige Builds führt `npm run check` auch `npm run test:compatibility` aus. Die gezielten Tests lassen sich nach `npm run build` separat starten. Vor einer produktiven Freigabe sollte zusätzlich der Wechsel mit den vor Ort installierten Paketen und einer Datenbanksicherung in einer getrennten Umgebung geprüft werden.
