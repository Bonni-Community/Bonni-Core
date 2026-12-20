# Bonni Core · gemeinsame Entwicklungsregeln

Diese Regeln gelten für die beiden Varianten dieses Repositorys.

- `main` pflegt den bisherigen TypeScript-Core; `x` pflegt den zusätzlichen TypeScript-Core mit NestJS/Fastify und eigener Projektstruktur.
- Neue Funktionen, fachliche Änderungen und Fehlerkorrekturen am bisherigen Core werden im selben Arbeitsauftrag auch in `x` eingepflegt. Die Umsetzung in x folgt Nest-Modulen, Services, Controllern und DTOs.
- Bonni-Core-x muss keine Kompatibilität mit der bisherigen TypeScript-StüberlApp oder deren regulären DEV-Ständen sicherstellen. Passe x nicht dafür an. Die geplante StüberlApp-x erhält eine eigene Anbindung und wird ausschließlich für Bonni-Core-x entwickelt. Der bisherige Core bleibt die Zielplattform der regulären StüberlApp.
- Übertrage fachliche Änderungen zwischen den Core-Linien, aber erhalte keine alten StüberlApp-Schnittstellen allein zur Kompatibilität in x. Die DEV-Nummern von Core und StüberlApp laufen je Produkt unabhängig.
- Prüfe bei jeder Änderung auf main die Auswirkungen auf x. Dokumentiere Umsetzung und Prüfung in beiden Varianten. Bereits vorhandene, noch offene Portierungen bleiben als solche kenntlich; eine zukünftige Änderung darf dadurch nicht vergessen werden.
- Der aktuelle Veröffentlichungskandidat heißt `Bonni Core v0.1.23` und basiert auf `Bonni-Core-0.1.22-x-DEV57`. Weitere Entwicklungsstände verwenden die Grundversion 0.1.23 und eine eigene fortlaufende DEV-Nummer.
- Halte Archivname, Paketversionen, API-Versionsangabe und Dokumentation bei einer Versionsänderung konsistent. Die Git-Zweignamen bleiben main und x.
- Lies `BRANCHES.md` für den Abgleich. Der Prüfstand in x darf erst auf einen neueren main-Commit gesetzt werden, wenn dessen Änderungen übertragen oder begründet als reine Dokumentations-/Verwaltungsänderung erfasst wurden.
- Bewahre Sicherheitsregeln und fachliche Datenanforderungen bei der Übertragung. App-Verträge gelten jeweils innerhalb ihrer Produktlinie; für x dürfen eigene Verträge entstehen. Die vollständige fachliche Funktionsgleichheit bleibt offen, bis die dokumentierte ursprüngliche Portierung abgeschlossen und geprüft ist.
