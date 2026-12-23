# Bonni Core v0.1.24 · installierbarer Container über GitHub Actions

Der bisher veröffentlichte Quellcode allein ist kein installierbares Produkt. Der neue Workflow `.github/workflows/core-x-container.yml` erstellt deshalb eine vollständige Linux-AMD64-Runtime mit Node.js 24 und trennt deren Bau von der Freigabe mit dem bereits vorhandenen Release-Schlüssel. Der private Schlüssel wird nicht nach GitHub übertragen. Der fest eingebundene Prüfschlüssel bleibt unverändert.

## 1. Finale Runtime vorbereiten

Ein Push auf `x` ohne Dateien unter `.release/core-x` startet die Vorprüfung. Sie verwendet den wiederverwendbaren, ausschließlich leseberechtigten Workflow `core-x-verify.yml` für Installation aus dem Lockfile, vollständigen Workspace-Bau, Typprüfung, Unit-/Frontend-/Mirror-Tests, die bisherigen Schnittstellen- und Modulverträglichkeitstests, HTTP-/PostgreSQL-Integration und Typinventar. Ein separater Job übernimmt ausschließlich dessen geprüftes Quellartefakt und legt über das vorhandene Quellpaket-Werkzeug den eigenen v0.1.24-Release-Entwurf an. Nur dieser Job erhält dafür Schreibrechte auf Repository-Inhalte. Ein vorhandener veröffentlichter Release kann durch ihn nicht verändert werden. Der frühere reine Quellpaket-Workflow bleibt manuell aufrufbar.

Erst nach erfolgreicher Vorprüfung löst der Containerbau die offiziellen Node-, PostgreSQL- und nginx-Images auf tatsächliche unveränderliche Digests auf. Das Zwischenimage `unsigned` enthält die vollständige endgültige Runtime, installierte Abhängigkeiten und gebaute Oberflächen. `integrity:prepare` läuft nach dem letzten Kopier- und Berechtigungsschritt. Ohne gültige `CORE-INTEGRITY.json` verweigert dieses Image den Start.

Der Workflow exportiert zwei getrennte Actions-Artefakte, jeweils an Commit und Laufversuch gebunden:

- `bonni-core-signing-0.1.24-<Commit>-r<Versuch>` enthält `runtime.tar.gz`, `CORE-INTEGRITY.pending.json`, `PREPARED.json`, Prüfsummen und Signierhinweise.
- `bonni-core-unsigned-image-0.1.24-<Commit>-r<Versuch>` enthält das genaue ursprüngliche Docker-Image, dasselbe `PREPARED.json` und Prüfsummen. Es wird später unverändert weiterverwendet.

Der exportierte Runtimebestand wird erneut gegen die vorbereitete Inventarliste geprüft. `PREPARED.json` bindet Herkunftsrepository, Workflow, Commit, Lauf und Versuch, Plattform, Architektur, Node-Hauptversion, öffentlichen Signierfingerabdruck, Basisimage-Digests, Docker-Image-ID sowie die SHA-256-Werte beider Archive. Die Artefakte laufen nach 30 Tagen ab. Danach muss ein neuer konkreter Runtimebau vorbereitet und freigegeben werden.

## 2. Mit dem vorhandenen Schlüssel freigeben

Das Signierartefakt wird unter Linux mit Node.js 24 in einen eigenen Ordner entpackt. Nach Kontrolle der Prüfsummen im Ordner `runtime` das vorhandene Werkzeug verwenden:

```bash
npm run integrity:sign -- --keystore /PFAD/ZUM/VORHANDENEN/bonni.private.json --password-stdin --key-id bonni-release-set-01
npm run integrity:verify
```

Dabei weder `npm ci` noch einen erneuten Build ausführen. Der Keystore muss außerhalb der Runtime liegen und private POSIX-Dateiberechtigungen haben. Die reguläre verdeckte Passwortabfrage bleibt lokal. Alternativ kann die bestehende sichere Laboroberfläche den vorhandenen Keystore nach normaler Laboranmeldung verwenden; sie darf keinen Ersatzsignierer erzeugen.

Erforderlich ist genau der bestehende Release-Schlüssel mit dem öffentlichen SPKI-Fingerabdruck:

`4e59e71e429d2ddd98a285a464b354ada18ca710420221613b92bd83db3f87bd`

Ein früheres delegiertes `bonni-build-*`-Bauzertifikat ersetzt diesen Schlüssel nicht. Der aktuelle Runtimeprüfer akzeptiert ausschließlich den fest eingebundenen `bonni-release-set-01`. Ist dessen vorhandener privater Keystore nicht erreichbar, bleibt die endgültige Veröffentlichung gesperrt. Der vorbereitete Bau ist dann ein prüfbares Zwischenprodukt und wird nicht als installierbarer signierter Release ausgegeben.

Nur die entstandene öffentliche `CORE-INTEGRITY.json` und das ursprüngliche öffentliche `PREPARED.json` werden zur Fortsetzung benötigt. Im unveränderten Quellcheckout des vorbereiteten Commits:

```bash
node .github/scripts/core-x-container.mjs approval /PFAD/PREPARED.json /PFAD/runtime/CORE-INTEGRITY.json
```

Das Hilfswerkzeug erzeugt ausschließlich `.release/core-x/approval.json` und `.release/core-x/CORE-INTEGRITY.json`. Es liest keinen privaten Schlüssel. Seine Vorprüfung bindet das öffentliche Dokument an die vorbereitete Inventarliste; die verpflichtende vollständige kryptografische Prüfung folgt im ursprünglichen Image. Die beiden öffentlichen Dateien als einzigen Folgecommit nach `x` übertragen. Änderungen anderer Dateien nach dem vorbereiteten Commit verlangen einen neuen Runtimebau.

## 3. Exaktes Image fertigstellen und tatsächlich installieren

Der Folgepush wählt automatisch den zweiten Schritt. Actions prüft den erfolgreichen ursprünglichen Lauf, dessen Workflow, Commit, Versuch und Repository. Es lädt genau dessen ursprüngliches Image-Artefakt, kontrolliert seine Größe und SHA-256 sowie seine tatsächliche Docker-Image-ID. Der öffentliche Freigabebeleg muss exakt zu `PREPARED.json` und zur signierten Inventarliste passen.

Vor einer Änderung prüft der unveränderte ursprüngliche Runtimeprüfer die Root-Signatur und den vollständigen Dateibestand im ursprünglichen Image. `Dockerfile.signed` übernimmt danach dasselbe Image und ausschließlich die öffentliche Signaturdatei. Es installiert keine Abhängigkeiten und baut keine Programmdatei neu. Auch sein Bau muss die normale Integritätsprüfung bestehen.

Die tatsächliche Abnahme startet eine wegwerfbare Compose-Installation mit PostgreSQL und nginx. Sie prüft Datenbank-Bootstrap, echte Anmeldung, API-Version, bereitgestelltes Frontend, gespeicherte Identität nach Neustart sowie die Sperre unsignierter und veränderter Laufzeiten. Anschließend wird das fertige Installations-ZIP mit seinen drei enthaltenen Images nochmals über den tatsächlichen Offline-Installer eingerichtet und durch Anmeldung geprüft. Seine Datei- und Image-ID-Prüfung sowie `pull_policy=never` bleiben aktiv. Private Fach-App-Pakete werden dafür nicht in den öffentlichen Core-Workflow übernommen; ihre zusätzliche Abnahme läuft im jeweiligen privaten App-Repository.

## 4. Installationspaket veröffentlichen

Nur nach allen Prüfungen steht `64-Bit-Bonni-Core-v0.1.24-AMD64.zip` zur Veröffentlichung bereit. Es enthält Compose-Konfiguration, Einrichtungswerkzeug, Anleitung, unveränderliche Imageverweise und Image-IDs, Prüfsummen, die öffentliche Integritätsreferenz und die drei Offline-Imagearchive. Das zusätzliche `Bonni-Core-v0.1.24-AMD64-Installation.json` bindet das ZIP an Baucommit, öffentlichen Freigabecommit, GitHub-Lauf, vorhandenen Signierfingerabdruck und die tatsächlichen Container- und Offline-Prüfungen.

Das neue Core-Image erhält einen eigenen Bau-Tag in der bestehenden GHCR-Ablage. Die Installationsdateien verwenden dessen unveränderlichen Digest. Der eigene v0.1.24-Entwurf enthält den geprüften Vorbereitungscommit und sein Quellpaket. Erst der abschließende Veröffentlichungsjob ergänzt die geprüften Installationsdateien und veröffentlicht diese Version. Der Tag wird nicht auf den späteren öffentlichen Signaturcommit verschoben. Die veröffentlichten Dateien und Tags von v0.1.23 bleiben unverändert. Bereits veröffentlichte installierbare Dateien werden bei abweichenden Bytes nicht überschrieben.

Die Wartungsinstallation ergänzt die feste Stüberl-Domäne neben dem bisherigen Kontor-Vertrag. Signaturprüfung, Sicherung, isolierte Datenbankrollen, Versionsvergleich und Abhängigkeitsprüfung bleiben erforderlich. Ein kompatibler freigegebener Hub ist Voraussetzung der StüberlApp. Seine eigenständige Freigabe und die tatsächliche gemeinsame App-Installation gehören zur zusätzlichen Abnahme im privaten App-Projekt; ein Core-Bau allein bestätigt sie nicht.

Dieser Ablauf verändert keine vorhandene Bonni-Installation oder Datenbank. Die Einrichtung beziehungsweise eine bestehende Datenbankmigration ist eine eigene Aufgabe. Hinweise zu Neuinstallation, Offlinebetrieb und Sicherung stehen in `deploy/core-x/README-DE.md`.
