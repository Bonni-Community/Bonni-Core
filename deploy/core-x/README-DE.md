# Bonni Core v0.1.24 installieren

Dieses Paket ist für Docker Engine mit Docker Compose ab v2.17 auf Linux gedacht. Es verwendet den Core mit NestJS/Fastify, Node.js 24 und der Version 0.1.24. Programme und Daten bleiben getrennt. Es stellt keinen Umzug einer vorhandenen Express-Installation oder einer älteren Vereinsdatenbank dar.

Eine endgültige Auslieferung muss `release.env`, `SHA256SUMS`, das signierte Core-Image und die hier beschriebenen Installationsdateien enthalten. Der reine Quellcode oder das Zwischenimage `unsigned` reicht nicht aus. Der Core startet ausschließlich mit einer gültigen Referenzsignatur des bereits vorhandenen Schlüssels `bonni-release-set-01`. Die Einrichtung erstellt keinen neuen Signierschlüssel.

## Neuinstallation

1. Das vollständige Installationspaket in einen eigenen dauerhaften Ordner entpacken.
2. Docker Engine und Compose ab v2.17 müssen bereits verfügbar sein. Der Benutzer benötigt Zugriff auf den Docker-Dienst.
3. Optional `settings.env.example` nach `.env` kopieren und Name, Port oder bestehende öffentliche HTTPS-Adresse anpassen. Standard ist `http://127.0.0.1:8080` auf dem Docker-Rechner. Für einen ausdrücklich gewünschten direkten LAN-Zugriff kann `BONNI_HTTP_BIND=0.0.0.0` eingetragen werden.
4. Im Paketordner ausführen:

```bash
bash install.sh
```

Der Installer fragt das anfängliche Bonni-Administratorkennwort verdeckt zweimal ab. Es muss mindestens acht Zeichen und Groß-/Kleinbuchstaben, Zahlen und Sonderzeichen enthalten; offensichtliche Standardkennwörter werden vom bestehenden Core verweigert. Benutzername ist `admin`. Das Kennwort kann anschließend in Bonni geändert werden. Ein erneuter Bootstrap setzt ein vorhandenes Benutzerkennwort nicht zurück.

Die erstmalige Einrichtung erzeugt getrennte zufällige Datenbank- und Datenverschlüsselungsgeheimnisse. Sie bleiben im privaten Ordner `.secrets`. Dieser Ordner hat Modus 0700 und muss gemeinsam mit den Daten gesichert werden. Die enthaltenen Dateien sind innerhalb des Containers für den nicht privilegierten Prozess lesbar; andere Host-Benutzer können den privaten Elternordner nicht durchlaufen. Bonni verwendet keine mitgelieferten Produktivkennwörter.

`release.env` bindet die Images an die im Release festgehaltenen unveränderlichen Digests. Es ist keine Datei zur freien Auswahl anderer Core-Versionen. Eigene Einstellungen gehören ausschließlich in `.env`.

## Offline-Installation

Das vollständige Offline-Paket enthält zusätzlich `images/core.tar.gz`, `images/database.tar.gz` und `images/proxy.tar.gz`. Nach Entpacken:

```bash
bash install.sh offline
```

Die Prüfsummen aller drei Archive werden geprüft. Anschließend werden ihre tatsächlichen Docker-Image-IDs mit `release.env` verglichen. Compose verwendet danach lokale Tags mit `pull_policy=never`; ein fehlendes Image wird nicht unbemerkt über das Internet ergänzt. Die Core-Signaturprüfung bleibt dieselbe wie bei der Online-Installation.

## Daten und Betrieb

Die Compose-Installation enthält PostgreSQL, den einmaligen Datenbank-Bootstrap, Core und nginx. Für ausdrücklich gestartete App-Installationen gibt es außerdem den kurzlebigen Wartungsdienst `app-install`. Die Datenbank veröffentlicht keinen Host-Port. Der Core behält seine bestehenden Loopback-Bindungen auf 3110 und 3111. nginx teilt den Netzwerk-Namensraum des Core und veröffentlicht ausschließlich die Plattformoberfläche über Port 8080. Die lokale Systemoberfläche auf 3111 wird dadurch nicht öffentlich.

Der Bootstrap verwendet die administrative Datenbankidentität nur zur Einrichtung beziehungsweise erlaubten Schemaerweiterung. Der reguläre Core erhält dieses Datenbankgeheimnis nicht. Seine Domänenverbindungen werden über die vorhandene verschlüsselte Routingdatei und getrennte Laufzeitrollen geladen. Ohne erfolgten Bootstrap oder vorhandenen Administrator wird der Containerstart verweigert.

Der Core läuft als UID/GID 1000, mit schreibgeschütztem Image-Dateisystem und ohne zusätzliche Linux-Capabilities. Persistente Bereiche sind eigene Docker-Volumes:

| Volume | Inhalt |
| --- | --- |
| `database` | PostgreSQL-Daten einschließlich isolierter Domänen und Spiegeljournale |
| `bonni` | Verschlüsseltes Routing, Produktzustand, Dokumente, Logs, Installationszustand und Lizenzkatalog |
| `modules` | Separat installierte, durch den bestehenden Modulmanager geprüfte Apps und Erweiterungen |

Das Modul-Volume liegt unter `/opt/bonni/core/modules`, außerhalb der festen geschützten Core-Bereiche. Dadurch erreichen Module über die reguläre Node-Auflösung die bereits geprüften Core-Abhängigkeiten; die geschützten Quellen, Builds und `node_modules` werden durch eine App-Installation nicht neu gebaut oder verändert. Kontor benötigt zusätzlich die vor dem Core-Bau deklarierte und freigegebene `@napi-rs/canvas`-Abhängigkeit.

Zum Stoppen ohne Datenlöschung:

```bash
docker compose --env-file .env --env-file release.env down
```

Bei einer Offline-Installation zusätzlich `--env-file .resolved-images.env` verwenden. `down -v` löscht die Daten-Volumes und gehört nicht zu einem regulären Stop oder Update.

## Signierte App oder Hub installieren

Nach der Core-Einrichtung kann ein freigegebenes Paket über die kurzlebige Core-Wartungsinstallation übernommen werden. Die Wartung unterstützt die fest zugeordneten Datendomänen von KontorApp, StüberlApp und Hub. Beispielsweise:

```bash
bash install-app.sh /Pfad/KontorApp-v0.0.1.zip
```

Für StüberlApp wird das separat freigegebene Paket verwendet:

```bash
bash install-app.sh /Pfad/StueberlApp-v0.0.6.zip
```

StüberlApp benötigt ein kompatibles, regulär freigegebenes und aktiviertes Hub-Paket für das gemeinsame Lager. Installiere zuerst dessen separat signiertes Add-on-ZIP mit demselben `install-app.sh`-Befehl und anschließend StüberlApp. Hub wird mit den vorhandenen Signaturen `RELEASE` und `ADDON:HUB` geprüft; die dafür bestätigte öffentliche Hub-Identität muss im signierten Core enthalten sein. Fehlt diese Voraussetzung, verweigert der Core die Installation. Die StüberlApp-Datei enthält keine Ersatzfassung des Hub.

Der Helfer kopiert ausschließlich die gewählte Paketdatei in den bestehenden Updateeingang. Der Core prüft weiterhin beide erforderlichen Paketsignaturen, die vollständige Dateiliste, Version, Freigabefolge, Mindest-Core-Version, Modulvertrag und Abhängigkeiten. Ein Quellcode-ZIP oder ein unsigniertes Baupaket wird dadurch nicht installierbar.

Während der Wartung stoppen Core und Proxy kurz. Nur der einmalige Wartungsdienst erhält das administrative Datenbankgeheimnis. Er übergibt die Verbindung gezielt an den geprüften Core-Installationsablauf und bereitet ausschließlich die dafür unterstützte, signierte App-Domäne vor. Die normale Core-Umgebung erhält weder dieses Geheimnis noch allgemeine DDL-Rechte. Die neue App wird über den vorhandenen Installationsablauf mit dessen Sicherungs-, Registry- und Rückrollregeln übernommen. Anschließend starten Core und Proxy wieder. Ein vorhandenes Bonni-Administratorkennwort bleibt erhalten.

KontorApp verwendet weiterhin ihren bestehenden begrenzten Schemavertrag. StüberlApp erhält ihre eigene, geprüfte Domäne. Hub verwendet ausschließlich seine sechs festgelegten Modelle in der getrennten Domäne `hub`; sein Laufzeitkonto kann weder Tabellen anlegen noch auf Core zugreifen. Vorhandene andere Domänen und ihre Verbindungsdaten werden erhalten. Die Wartung stellt keinen allgemeinen SQL-, Shell- oder Paketmanagerzugang dar. Die Pakete bleiben im eigenen Modul-Volume; der geschützte Core wird weder umgebaut noch nachträglich mit `npm install` verändert. Ein vorhandener höherer Paketstand wird durch ein niedrigeres Release nicht herabgestuft.

## Aktualisierung dieser Installation

Vor Änderungen Datenbank, alle drei Volumes und `.secrets` sichern. Die neuen geprüften Installationsdateien im bestehenden Ordner bereitstellen; `.env`, `.secrets` und die Volumes erhalten. Anschließend:

```bash
bash install.sh update
```

Ein Update einer anderen Produktlinie, eine automatische Rückkehr zu älteren Datenbankschemas und ein Downgrade werden hiermit nicht zugesichert. Ein reines Quellcode-Paket enthält kein lauffähiges Container-Image. Bereits veröffentlichte Dateien von v0.1.23 werden für dieses Release nicht ersetzt.

## Bau und Abnahme

`Dockerfile` baut sämtliche fünf aktiven Workspaces mit dem gemeinsamen Lockfile und Node 24. Nach vollständigem Bau und Lizenzinventar erzeugt erst die endgültige Runtime `CORE-INTEGRITY.pending.json`. Diese konkrete Runtime wird zum Signieren exportiert. `Dockerfile.signed` übernimmt anschließend dasselbe Zwischenimage und ausschließlich die extern erstellte öffentliche `CORE-INTEGRITY.json`. Es installiert keine Pakete nach und baut nichts neu. Sein Bau verweigert eine nicht passende oder ungültige Signatur.

Die maßgeblichen Basisimage-Digests und Image-IDs stehen im tatsächlichen CI-Bauergebnis. Der Container-Abnahmelauf `smoke.sh` prüft mit einer wegwerfbaren PostgreSQL-Instanz den signierten Start, Datenbank-Bootstrap, echte Anmeldung, API-Version, bereitgestelltes Frontend, gespeicherte Identität nach Neustart sowie die erwartete Sperre unsignierter oder veränderter Laufzeiten. Der Proxy wird bei einem ausdrücklichen Compose-Neustart des Core mit neu gestartet. Ein Quellbuild allein ersetzt diese Abnahme nicht. Tatsächliche Kontor- und Stüberl-Installationen einschließlich Hub und Laufzeitprüfung sind zusätzliche Modulabnahmen.

Diese Dateien sind Installationsvorbereitung. Eine erfolgreiche signierte Container-Abnahme und endgültige Releasefreigabe werden erst durch den tatsächlichen CI-Lauf bestätigt.
