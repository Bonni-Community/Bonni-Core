# Bonni Core · gemeinsame Entwicklungsregeln

Diese Regeln gelten für die beiden Varianten dieses Repositorys.

- `main` pflegt den bisherigen TypeScript-Core; `x` pflegt den zusätzlichen TypeScript-Core mit NestJS/Fastify und eigener Projektstruktur.
- Neue Funktionen, fachliche Änderungen und Fehlerkorrekturen am bisherigen Core werden im selben Arbeitsauftrag auch in `x` eingepflegt. Die Umsetzung in x folgt Nest-Modulen, Services, Controllern und DTOs.
- Bonni-Core-x muss keine Kompatibilität mit der bisherigen TypeScript-StüberlApp oder deren regulären DEV-Ständen sicherstellen. Passe x nicht dafür an. Die StüberlApp-x hat eine eigene Anbindung und wird ausschließlich für Bonni-Core-x entwickelt. Der bisherige Core bleibt die Zielplattform der regulären StüberlApp.
- Übertrage fachliche Änderungen zwischen den Core-Linien, aber erhalte keine alten StüberlApp-Schnittstellen allein zur Kompatibilität in x. Die DEV-Nummern von Core und StüberlApp laufen je Produkt unabhängig.
- Prüfe bei jeder Änderung auf main die Auswirkungen auf x. Dokumentiere Umsetzung und Prüfung in beiden Varianten. Bereits vorhandene, noch offene Portierungen bleiben als solche kenntlich; eine zukünftige Änderung darf dadurch nicht vergessen werden.
- Der aktuelle Veröffentlichungskandidat heißt `Bonni Core v0.1.24` und übernimmt die kompatiblen Weiterentwicklungen bis `Bonni-Core-0.1.22-x-DEV64` auf Basis des veröffentlichten Core v0.1.23. Paketversionen und API-Versionsangabe bleiben konsistent.
- Halte Archivname, Paketversionen, API-Versionsangabe und Dokumentation bei einer Versionsänderung konsistent. Die Git-Zweignamen bleiben main und x.
- Lies `BRANCHES.md` für den Abgleich. Der Prüfstand in x darf erst auf einen neueren main-Commit gesetzt werden, wenn dessen Änderungen übertragen oder begründet als reine Dokumentations-/Verwaltungsänderung erfasst wurden.
- Bewahre Sicherheitsregeln und fachliche Datenanforderungen bei der Übertragung. App-Verträge gelten jeweils innerhalb ihrer Produktlinie; für x dürfen eigene Verträge entstehen. Die vollständige fachliche Funktionsgleichheit bleibt offen, bis die dokumentierte ursprüngliche Portierung abgeschlossen und geprüft ist.

## Verbindliche Abwärtskompatibilität ab DEV64

Diese Regel gilt dauerhaft für Bonni Core, alle bestehenden und künftigen Apps, Add-ons, Plugins und Brücken. Sie gilt innerhalb jeder Produktlinie für beide Rollen, also beim Bereitstellen und beim Nutzen von Schnittstellen.

1. Erhalte jede veröffentlichte Schnittstellenversion. Bewahre Dienstkennungen, Methoden, Routen, Nachrichten, Ein- und Ausgaben, Fehlerverhalten und die fachliche Bedeutung der Aufrufe. Bisherige Daten und Einstellungen müssen lesbar bleiben. Neue optionale Angaben dürfen das bisherige Verhalten beim Weglassen nicht verändern.
2. Erweitere bestehende Versionen nur kompatibel. Führe für abweichendes Verhalten eine neue Version parallel ein. Bediene die alte Version bei Bedarf über einen Adapter und teste die bisherigen Aufrufe. Bewahre beispielsweise V1 auch nach Einführung von V2 und V3.
3. Verwende als Verbraucher nur tatsächlich verfügbare Versionen. Wähle die gemeinsam unterstützte Schnittstelle. Nutze bei optionalen Neuerungen den bisherigen Weg, solange er sicher verfügbar ist. Begründe neue Pflichtabhängigkeiten fachlich. Kopple keine DEV-Nummern und erzwinge kein Begleitupdate allein wegen einer höheren Produktversion.
4. Prüfe jede betroffene Schnittstelle vor der Freigabe mit einem unveränderten bisherigen Verbraucher. Prüfe auch das Verhalten eines neuen Verbrauchers bei einem älteren Anbieter. Behalte frühere Referenzen und Tests bei. Ergänze für neue Versionen eigene Fälle. Ein fehlschlagender Altfall darf nicht durch Überschreiben des bisherigen Sollstands verschwinden.
5. Halte Identitäts-, Rechte-, Mandanten-, Datenschutz- und Signaturprüfungen in jeder Version aufrecht. Kann der bisherige Aufruf nicht sicher bedient werden, sperre die betroffene Freigabe, dokumentiere den Konflikt und kläre ihn vor der Veröffentlichung. Lass andere Pakete und vorhandene Daten unverändert.

Siehe [Prüfung der Schnittstellen](docs/DEV64-SCHNITTSTELLEN.md) und [Regeln für Folgeversionen](BRANCHES.md#schnittstellen-in-folgeversionen).
