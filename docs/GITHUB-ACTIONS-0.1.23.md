# Bonni Core v0.1.23 · GitHub-Vorprüfung

Aktueller Nachfolger: Der installierbare Container verwendet jetzt [CORE-X-INSTALLABLE-GITHUB.md](CORE-X-INSTALLABLE-GITHUB.md). `core-x-verify.yml` stellt die gemeinsame vollständige Vorprüfung bereit; `core-x-container.yml` übernimmt die Push-Auslösung. Der hier beschriebene ursprüngliche Quellcode-Workflow ist inzwischen nur noch manuell aufrufbar. Die bereits veröffentlichten Quellcode-Assets bleiben erhalten.

Ein Push auf den Zweig `x` startet `.github/workflows/core-x-release.yml`. Der Lauf ist auf `Bonni-Community/Bonni-Core` und `refs/heads/x` begrenzt. Es gibt keinen Pull-Request- oder `pull_request_target`-Auslöser. `workflow_dispatch` ist zusätzlich deklariert; GitHub bietet diesen manuellen Auslöser erst an, wenn der Workflow im Standardzweig registriert ist. Die erste Übertragung auf `x` verwendet den Push-Auslöser.

Die Vorprüfung verwendet Node.js 24.24.0 und das vorhandene Lockfile. Sie prüft zuerst die Versionsangaben aller fünf Workspaces, interne Paketabhängigkeiten und die bytegleiche TypeScript-Herkunftsreferenz. Danach folgen `npm ci`, der vollständige Workspace-Bau, `typecheck:workspaces`, `npm test`, `test:integration`, `inventory` und `types:audit`. Der bestehende Unit-Lauf enthält auch Frontend- und Mirror-Journal-Tests. Der Integrationslauf richtet seine eigene vorübergehende PostgreSQL-Datenbank ein und entfernt sie anschließend. Produktionsdaten oder Produktionssignierschlüssel werden dafür nicht verwendet.

Bei einem Fehler bleibt der Folgejob gesperrt. Die tatsächlich erzeugten Protokolle stehen als Actions-Artefakt `bonni-core-0.1.23-checks-<Commit>` bereit. Alte, importierte Ergebnisdateien werden vor der Prüfung im wegwerfbaren Checkout entfernt, damit sie bei einem frühen Fehler nicht als neue Ergebnisse erscheinen.

Erst nach allen erfolgreichen Prüfungen entsteht aus `git archive` das Quellpaket des exakten eingecheckten Commits. Generierte Builds und Abhängigkeiten aus dem Testlauf gelangen dadurch nicht in das Quellarchiv. Ein separater CI-Prüfnachweis bindet Prüflauf, Versuch, Commit, Version und SHA-256 des Quellpakets. Die Prüfsummendatei erfasst ZIP und Prüfnachweis. Diese Prüfsummen und der CI-Nachweis sind keine Produktionssignatur.

Der getrennte Folgejob erhält ausschließlich für die Veröffentlichung `contents: write`. Er übernimmt das bereits geprüfte Actions-Artefakt und kontrolliert dessen Version, Commit, Prüflauf und Prüfsumme. Anschließend erstellt oder aktualisiert er den Release-Entwurf **Bonni Core v0.1.23** mit folgenden Dateien:

- `Bonni-Core-v0.1.23-Quellcode.zip`
- `Bonni-Core-v0.1.23-CI-Pruefung.json`
- `SHA256SUMS.txt`

Der Entwurf ist als Vorabversion gekennzeichnet und wird nicht automatisch veröffentlicht oder zur neuesten stabilen Version erklärt. Die Suche verwendet die authentifizierte, paginierte Release-Liste, damit ein bereits vorhandener unveröffentlichter Entwurf auch bei einer Wiederholung gefunden wird. Mehrere Releases mit demselben Tag, ein schon veröffentlichter Release, ein fremder Entwurf und ein gleichnamiger Tag auf einem anderen Commit werden abgewiesen. Ein veralteter Lauf, für den inzwischen ein neuerer `x`-Commit existiert, verändert den Entwurf nicht. Nach dem Hochladen kontrolliert der Job GitHubs Dateigröße, Uploadstatus und SHA-256 jeder Datei. Zwei gezielte Helferprüfungen decken diese Eigentumsgrenzen und die Wiederholung mit einem Entwurf auf der zweiten Listenseite ohne erneute Release-Erstellung oder identische Datei-Uploads ab.

Der aktuelle Quellstand ist auf Version 0.1.23 angehoben. Die historische Beschreibung der lokalen Kandidatenvorbereitung in `RELEASE-PROVENANCE.json` bleibt eine Herkunftsangabe. Für die tatsächliche GitHub-Prüfung ist der separate CI-Prüfnachweis des konkreten Laufs maßgeblich. Eine vollständige fachliche main/x-Portierung oder historische Git-Abstammung wird durch diese Prüfung nicht bestätigt.

Der Entwurf liefert noch keinen installierbaren Core-x-Container und keine autorisierte Runtime-Integritätsreferenz. Hierfür müssen der Containerbau auf die neue Workspace-Struktur umgestellt und die endgültige Runtime mit dem vorhandenen Release-Schlüssel signiert und geprüft werden. Der bisherige main-Workflow und seine stabilen Container-Downloads werden von diesem neuen Quellpaket-Workflow nicht geändert.
