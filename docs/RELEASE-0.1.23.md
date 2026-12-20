# Bonni Core v0.1.23 – Veröffentlichungskandidat

Die Version basiert auf Bonni-Core-0.1.22-x-DEV57 vom 19. Dezember 2026. Die Umbenennung erhöht die aktive Paket- und API-Version auf 0.1.23. Fachliche Funktionen bleiben auf dem DEV57-Stand, darunter das gemeinsame Dashboard, die anfangs leere Dokumentenablage, fortsetzbare Uploads sowie die optionale 7-Zip-Anbindung. Apps und Add-ons bleiben eigene Produkte.

Die historischen Entwicklungsberichte und die Herkunftsreferenz `migration/typescript` bleiben unverändert. Ein neuer main-Abgleich oder eine Produktionsfreigabe wird dadurch nicht bestätigt. Alte Docker-/Installationsdateien im Backend bleiben historische Betriebsdateien und erzeugen weiterhin den bisherigen Core; sie sind keine Installationsanleitung für diesen Kandidaten.

## Lokale Prüfung

Der Kandidat wurde mit Node.js 24.24.0 und npm 11 vollständig gebaut und lokal geprüft.

| Prüfung | Ergebnis |
| --- | --- |
| Vollständiger Workspace-Bau | bestanden |
| Workspace- und Test-Typprüfung | bestanden |
| Core-Unit-Tests | 383 bestanden |
| Frontend-Tests | 337 bestanden |
| Backend-Regressionsprüfungen | 69 bestanden |
| Mirror-Journal | 14 bestanden |
| Vollständige HTTP-/PostgreSQL-Integration einschließlich Rechte und Spiegelvorbereitung | bestanden |
| Quellinventar und Typabdeckung | bestanden |
| GitHub Actions | noch ausstehend |

Die lokale Prüfung verwendete getrennte temporäre Laufzeiten und wegwerfbare Testdatenbanken. Produktionsschlüssel und Produktionsdaten wurden nicht verwendet. Die GitHub-Vorprüfung wird beim Hochladen auf `x` unabhängig erneut ausgeführt und erstellt erst nach Erfolg den Quellpaket-Release-Entwurf. Ablauf und Grenzen stehen in [GITHUB-ACTIONS-0.1.23.md](GITHUB-ACTIONS-0.1.23.md).

Die Prüfung lässt sich mit Node.js 24 und npm 11 im Projektstamm wiederholen:

```bash
npm ci
npm run build
npm run typecheck:workspaces
npm test
npm run test:integration
npm run inventory
npm run types:audit
```

Die Tests nutzen getrennte temporäre Laufzeiten und Testdatenbanken. `npm run verify:baseline`, `npm run verify:port` und `npm run sync:check` benötigen den echten zugehörigen Git-Verlauf und den überprüften main-Zweig. Der Quell-ZIP-Import liefert diese nicht mit; diese Prüfungen dürfen nicht als bestanden ausgegeben werden.

## Produktionsfreigabe

Nach einem vollständigen endgültigen Runtime-Bau `npm run integrity:prepare` und anschließend das vorhandene Werkzeug `npm run integrity:sign` mit dem bereits vorhandenen externen Release-Keystore verwenden. `npm run integrity:verify` muss erfolgreich sein. Es wird kein Ersatzschlüssel erstellt und keine Vertrauensprüfung umgangen. Eine Änderung nach der Freigabe erfordert erneuten Bau und autorisierte Signatur.

Der Kandidat wurde lokal gebaut und geprüft; Produktionssignierung und Installation wurden nicht ausgeführt. Der bisherige GitHub-Veröffentlichungsworkflow muss für einen installierbaren Core-x-Container zuerst auf die aktiven Workspaces und den neuen Programmeinstieg umgestellt und geprüft werden. Der gesonderte vorhandene Linux-Labor-Generator veröffentlicht bislang die frühere SYSTEM/backend-Struktur; ein Umbenennen der Verzeichnisse reicht nicht aus.
