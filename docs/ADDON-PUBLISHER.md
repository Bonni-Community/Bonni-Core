# Zertifizierte Docker-Add-on-Pakete

Das Docker-Add-on verwendet einen eigenen signierten Umschlag. Seine Kennung bleibt `addon.docker`; es wird weder als App umbenannt noch als Zusatzdatei in ein Core-OCI-Archiv eingeschleust. Der vorhandene Core-only-OCI- und Integritätsschutz bleibt erhalten. Der neue Add-on-Umschlag benötigt mindestens Bonni Core `0.1.22-x-DEV46`.

Die Datei `ADDON-RELEASE.json` enthält das Schema `bonni.standalone-addon/v1`, die Identität `DOCKER`, das Verzeichnis `docker` und ein vollständiges Datei-/Hashinventar. Die Nutzdaten liegen ausschließlich unter `PAYLOAD/ADDON/docker/`. Zwei unabhängig benötigte Freigaben signieren dieselben kanonischen Metadaten: `RELEASE` und `ADDON:DOCKER`. Der Präfix der Signaturdaten lautet `BONNI-STANDALONE-ADDON/v1` mit abschließendem Zeilenumbruch. App-Schlüssel und App-Umschläge gelten hierfür nicht.

## Vorbereiten ohne Schlüssel

Im geprüften Docker-Add-on-Quellbaum werden zunächst nur die im Lockfile festgelegten Laufzeitabhängigkeiten ohne Lifecycle-Skripte bereitgestellt. Der Publisher kopiert die feste Docker-Laufzeitstruktur und die exakt passende `ws`-Abhängigkeit. Entwicklungsabhängigkeiten, Profile und private Konfigurationen werden nicht übernommen. Private Schlüsselmarker, auch verschlüsselte Bonni-Keystore-Dokumente, erkennbare private Keystore-Dateinamen, Secret-Dateien, Links und Hardlinks werden abgewiesen.

```bash
node apps/backend/scripts/signature-release/create-certified-addon-release.mjs prepare \
  --source /absoluter/pfad/Bonni-Docker-Addon \
  --output /absoluter/pfad/DOCKER-SIGNIEREINGABE \
  --addon-id DOCKER \
  --minimum-core-version 0.1.22-x-DEV46 \
  --sequence 1 \
  --notes-file /absoluter/pfad/FREIGABEHINWEIS.txt
```

Der Ausgabeordner muss neu sein und außerhalb des Quellbaums liegen. Die Versionsangabe wird unverändert aus `package.json` und `module.manifest.json` übernommen. Beispielsweise bleibt `0.0.1+a-DEV.7` eine Entwicklungsversion mit Kanal `dev`. Der Publisher macht daraus keine stabile Version. Die spätere normale DEV-Installationsrichtlinie wird durch eine Signatur nicht ausgeschaltet. Die Sequenz muss zur bisherigen Add-on-Auslieferung passen; der Installer verhindert das erneute Installieren älterer oder derselben Sequenzen.

Die Vorbereitung erzeugt `ADDON-SIGNING-INPUT.json` mit Status `awaiting-operator-certification` und einen Unterordner `package`. Sie enthält noch keine Signatur und ist kein installierbares Add-on. Ausgabehash und Nutzdateninventar sind vor dem Signieren zu prüfen.

## Bestehendes Zertifizierungsprofil verwenden

Das Signieren verlangt einen vorhandenen verschlüsselten Bonni-Keystore mit den getrennten Scopes `release-set` und `addon:docker`. Die private Keystore-Datei muss vollständig außerhalb des Signiereingabeordners und seiner Nutzdaten liegen; dies wird vor dem Entsperren geprüft. Der bestehende Release-Schlüssel bleibt erhalten. Ein fehlender Add-on-Scope wird beim Signieren nicht automatisch erzeugt und niemals durch einen App-Schlüssel ersetzt.

Wenn ein Betreiber das bestehende Profil ausdrücklich erweitern möchte, unterstützt die Keystore-CLI den Befehl `add-addon` mit `--file <bestehender-keystore> --output <neue-datei> --addon docker`. Das Masterpasswort kommt ausschließlich über stdin. Die ursprüngliche Datei wird nicht verändert; Store-ID, Erstellungszeit und alle vorhandenen Schlüssel bleiben erhalten. Nur die ausdrücklich angeforderte neue Add-on-Identität kommt hinzu. Dieser Vorgang ist eine Betreiberaktion, kein Teil der schlüssellosen Paketvorbereitung.

Die Keystore-CLI kann anschließend mit `export-public` den öffentlichen Profilanteil ausgeben. Der neue Befehl `trust-candidate` erstellt daraus nur eine **neue öffentliche Kandidatendatei**:

```bash
node apps/backend/scripts/signature-release/create-certified-addon-release.mjs trust-candidate \
  --existing-trust /absoluter/pfad/APP-INSTALL-TRUST.json \
  --existing-trust-sha256 <gepruefter-bisheriger-dateihash> \
  --public-trust /absoluter/pfad/PUBLIC-TRUST.json \
  --public-trust-sha256 <gepruefter-export-dateihash> \
  --output /absoluter/pfad/APP-INSTALL-TRUST.candidate.json
```

Dabei muss die exportierte Release-Identität bereits exakt in der bisherigen Vertrauensdatei als `RELEASE` bekannt sein. Abweichende Release-Schlüssel, widersprüchliche Add-on-Schlüssel und Scope-Umbenennungen werden abgewiesen. Die bestehenden Quellen werden nicht verändert. Es erfolgt keine Aktivierung oder Registrierung auf einem laufenden Core. Der Betreiber muss den öffentlichen Kandidaten über den vorhandenen geprüften und signierten Core-Bau-/Auslieferungsweg aufnehmen. Diese Datei allein erteilt keine Start- oder Installationsfreigabe.

## Betreiberfreigabe und fertiges ZIP

Nach der Prüfung werden der Hash der Signiereingabe und der Hash der tatsächlich freigegebenen öffentlichen Vertrauensdatei ausdrücklich angegeben:

```bash
node apps/backend/scripts/signature-release/create-certified-addon-release.mjs sign \
  --input /absoluter/pfad/DOCKER-SIGNIEREINGABE \
  --input-sha256 <gepruefter-hash-von-ADDON-SIGNING-INPUT.json> \
  --keystore /absoluter/pfad/bestehendes-profil.bonni \
  --trust /absoluter/pfad/freigegebene-APP-INSTALL-TRUST.json \
  --trust-sha256 <gepruefter-hash-der-vertrauensdatei> \
  --core-version 0.1.22-x-DEV46 \
  --master-key-stdin
```

Das bestehende Signierprogramm muss das Masterpasswort über seine geschützte Eingabe an stdin übergeben. Passwörter als Kommandozeilenargumente oder im Chat sind nicht vorgesehen. Signierer und öffentlicher Vertrauensbestand müssen für beide Scopes exakt übereinstimmen. Änderungen an der geprüften Eingabe, Nutzdaten oder öffentlichen Vertrauensdatei sperren die Signierung.

Der Publisher prüft den erzeugten Umschlag mit dem echten Add-on-Verifier, erzeugt ein deterministisches ZIP, entpackt es erneut mit dem vorhandenen sicheren ZIP-Leser und prüft das entpackte Paket nochmals. Ein Beispielname ist `Bonni-Docker-Addon-v0.0.1a-DEV.7.zip`. Vorhandene Dateien werden nicht überschrieben; es wird nichts hochgeladen oder auf einem Server installiert. Ein fehlgeschlagener Lauf bleibt als unvollständiger Arbeitsordner erhalten und wird nicht automatisch fortgesetzt.

Lokale Installation und Updates verwenden danach den normalen Paketinstaller von Core46 und dessen bestehende Backup-, DEV-, Versions-, Sequenz- und Signaturkontrollen. Die normale Add-on-Installation zertifiziert kein Docker-Programmimage: Dafür bleibt zusätzlich ein eigenständig freigegebener signierter Programmkatalog mit festem OCI-Digest erforderlich.
