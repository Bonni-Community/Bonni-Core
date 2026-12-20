# DEV44 · Offline-Integritätsprüfung für Bonni Core x

## Stand und Schutzwirkung

Bonni-Core-0.1.22-x-DEV44 prüft seine geschützten Programmdateien beim Start gegen eine signierte Bestandsliste. Die Prüfung benötigt keine Netzwerkverbindung und keine zusätzliche Hardware. Sie erkennt geänderte Dateiinhalte, auch wenn eine Änderung die Dateigröße beibehält, sowie fehlende oder zusätzlich eingeschleuste Dateien innerhalb des festen Prüfbereichs.

Die Lieferung ist **signierfertig**. Sie enthält keinen privaten Produktionsschlüssel und erzeugt keinen Ersatzschlüssel. Eine gültige Produktionssignatur muss mit dem bereits freigegebenen Release-Schlüssel erstellt werden. Ohne gültige `CORE-INTEGRITY.json` verweigern die geschützten Starteinstiege den Start. Dieses Dokument beschreibt keine Bereitstellung auf einem laufenden Server.

Der feste öffentliche Vertrauensanker ist die vorhandene Release-Identität `bonni-release-set-01`. Er ist in den Prüfer einkompiliert. Weder das Manifest noch eine Umgebungsvariable kann beim Start einen anderen Schlüssel freigeben. Ein Entwicklerpasswort, eine aus einer Versionsnummer abgeleitete Hex-Zeichenfolge oder die bloße Dateigröße genügt nicht als Freigabe.

## Was geprüft wird

`CORE-INTEGRITY.json` enthält den signierten Payload mit der Core-Version, Betriebssystemplattform, Prozessorarchitektur, Node-Hauptversion und einer kanonisch sortierten Dateiliste. Reguläre Dateien werden mit relativem Pfad, Dateigröße und SHA-256 erfasst; ausführbare Dateirechte werden ebenfalls berücksichtigt. Zulässige Verknüpfungen innerhalb der Abhängigkeiten werden mit ihrem Ziel erfasst und gesondert geprüft. Verknüpfungen dürfen den festgelegten Schutzbereich nicht verlassen.

Der Prüfer legt den Umfang selbst fest. Ein signiertes Manifest kann ihn nicht durch eigene Ausschlussregeln verkleinern:

| Bereich | Geschützter Inhalt |
| --- | --- |
| `apps/api`, `apps/backend`, `apps/frontend` | Jeweils `src` und `dist` |
| `packages/contracts`, `packages/http` | Jeweils `src` und `dist` |
| `apps/backend/public/system` | Tatsächlich bereitgestelltes Core-Frontend |
| `apps/backend/scripts`, `apps/backend/prisma`, `apps/backend/ops` | Core-Werkzeuge, Prisma-Bestand und ausführbare Betriebswerkzeuge |
| `node_modules` | Installierte Laufzeit- und Buildabhängigkeiten einschließlich des generierten Prisma-Clients |
| Workspace-eigene `node_modules` | Falls vorhanden, die entsprechenden Abhängigkeiten der fünf Workspaces |
| Feste Metadaten | Root- und Workspace-`package.json`, `package-lock.json`, `apps/APP-INSTALL-TRUST.json` |
| Ausführungskonfiguration | `tsconfig.base.json`, die `tsconfig.json` der fünf Workspaces, `apps/backend/prisma.config.ts`, `apps/frontend/vite.config.js` |

Die zusätzliche Quellcodeabdeckung schützt auch die vorhandenen `tsx`-Starteinstiege. Nur `dist` zu prüfen würde veränderten Quellcode bei unverändertem Build nicht ausreichend erfassen.

Veränderliche Daten, Datenbanken, Logs, `.env`, Laufzeit-Einstellungen sowie separat installierte Apps gehören nicht zur Core-Dateiliste. Brandingdaten bleiben im dafür vorgesehenen Datenbereich veränderlich; in den Core-Build eingearbeitete Frontenddateien gehören zum geschützten Bestand. Apps behalten ihre bestehenden Installations- und Vertrauensregeln.

## Prüfung beim Start

Die folgenden nativen Einstiege importieren den synchronen Prüfer vor Dotenv-, Anwendungs-, Datenbank- und Addon-Code:

- API-Start und API-Anwendungsfabrik;
- regulärer und redundanter Backendserver;
- Modulmanagerserver;
- direkte Core-Anwendungsfabriken.

Die API verwendet hierfür einen festen relativen Import zum Backend-Prüfer. Ein direkter Start des kompilierten Backendservers umgeht die Prüfung daher nicht. Die dünnen älteren Einstiegdateien delegieren an diese geschützten nativen Einstiege.

Auch die vier vorgeschalteten Startwerkzeuge prüfen mit einem festen relativen Import, bevor weitere Runtime-Module oder untergeordnete Wartungsprogramme ausgeführt werden: `scripts/runtime/local-source-update-start-gate.mjs`, `scripts/setup/local-source-update-gate.mjs`, `scripts/runtime/run-host-backend-entry.mjs` und `scripts/runtime/start-backend.mjs`, jeweils unter `apps/backend`. Damit greifen die Prüfungen bereits in den vorhandenen `prestart`-/`predev`- und Host-Startwegen. Eigenständige Build- und Wartungswerkzeuge erhalten dadurch keinen pauschalen Startguard.

Die Prüfung läuft auch bei `NODE_ENV=development` oder `test`. Es gibt keinen allgemeinen ENV-Schalter zum Überspringen, keinen automatischen Vertrauensimport und keine automatische Übernahme neuer Hashwerte. Bei fehlender Signatur, unbekannter Schlüsselidentität, abweichendem Runtimeprofil oder verändertem Bestand wird der Start abgebrochen. Eine fehlgeschlagene Prüfung wird nicht als Erfolg zwischengespeichert.

Das Core-Verzeichnis stammt aus dem Ort des Prüfermoduls. `BONNI_PROGRAM_ROOT` und `BONNI_PROJECT_ROOT` können die Prüfung nicht auf einen anderen Baum umlenken. Produkt-, Modul- und Datenverzeichnisse bleiben separat konfigurierbar.

Externe Prisma-Engines lassen sich nicht über `PRISMA_QUERY_ENGINE_LIBRARY`, `PRISMA_QUERY_ENGINE_BINARY`, `PRISMA_SCHEMA_ENGINE_BINARY` oder `PRISMA_MIGRATION_ENGINE_BINARY` einschleusen. Alle vier Pfadvariablen werden abgewiesen, sobald sie ausdrücklich gesetzt sind, auch mit leerem Wert. Die Konfigurationsprüfung greift nach dem Laden von Dotenv; vor der Konstruktion eines Datenbankclients wird sie erneut ausgeführt. Die mitgelieferten und erfassten Engines werden ohne solche Pfadüberschreibungen verwendet.

Nach dem Laden der Konfiguration und erneut beim Einbinden des Frontends wird dessen Pfad gebunden. Zulässig sind ausschließlich die eigenen Verzeichnisse `apps/backend/public` beziehungsweise `apps/backend/public/system` sowie `apps/frontend/dist`. Verzeichnisumleitungen über Symlinks werden beim tatsächlichen Einbinden abgewiesen.

Die von Buildwerkzeugen genutzte Konfiguration verwendet ausschließlich die separate Pfadbindungsbibliothek. Sie startet keine Signaturprüfung und verlangt kein bereits vorhandenes Manifest. Dadurch kann der vollständige Build vor dem Signieren entstehen.

## Vorgefertigtes Signierpaket für Linux x64 und Node 24

`Bonni-Core-0.1.22-x-DEV44-Signierpaket-Linux-x64-Node24.zip` enthält den vollständigen Build, die endgültigen Abhängigkeiten einschließlich `node_modules` und die vorbereitete `CORE-INTEGRITY.pending.json`. Es enthält keine Produktionssignatur, keinen privaten Schlüssel und keine Schlüssel oder Signaturen aus Testfixtures. Die eigene Freigabe mit dem vorhandenen Release-Schlüssel steht noch aus.

Dieser Bestand wurde für **Linux x64 mit glibc, OpenSSL 3 und Node 24** gebaut. Die Node-Programmdatei und eine externe Datenbank sind nicht enthalten; diese Laufzeitvoraussetzungen müssen auf dem Zielsystem bereitstehen.

Das Archiv unter Linux mit `unzip` in ein eigenes Verzeichnis auspacken und anschließend in den Projektstamm mit `package.json` wechseln:

```bash
unzip Bonni-Core-0.1.22-x-DEV44-Signierpaket-Linux-x64-Node24.zip
```

Symlinks und ausführbare Dateirechte müssen erhalten bleiben. Das Archiv deshalb nicht zuvor unter Windows entpacken und neu verpacken. Sämtliche geschützten Dateien müssen dem vorbereiteten Bestand entsprechen.

Für dieses fertige Signierpaket sind **kein `npm ci`, kein Build und kein erneutes `integrity:prepare`** erforderlich. Direkt mit einem der unten beschriebenen Signierwege fortfahren, danach `npm run integrity:verify` und `npm start` ausführen. Die benötigte lokale Datenbank- und Laufzeitkonfiguration wird unabhängig davon eingerichtet.

Bei einer anderen Plattform, Architektur oder Node-Hauptversion muss ein eigener Bestand gebaut und neu vorbereitet werden. Dasselbe gilt, sobald `npm ci`, ein neuer Build oder andere Änderungen am geschützten Bestand vorgenommen werden. Dafür den folgenden Quellablauf verwenden.

Das Signierpaket ist eine lokale Auslieferung. Eine Installation oder ein erfolgreicher Livebetrieb auf BoCo wird damit nicht behauptet.

## Eigenen Runtime-Bestand aus dem Quellarchiv bauen

Das Quellarchiv enthält kein `node_modules`. Abhängigkeiten und Build müssen daher auf dem vorgesehenen Linux-Runtime mit der vorgesehenen Architektur und Node-Hauptversion fertiggestellt werden. Die Bereitstellung der npm-Abhängigkeiten kann eine Verbindung zu deren Paketquellen oder einen vorab bereitgestellten Paketbestand benötigen. Der spätere Prüflauf und Betrieb sind offline möglich.

Im entpackten Projektstamm zunächst die normalen Buildvoraussetzungen und die benötigte lokale Konfiguration herstellen. Danach:

```bash
npm ci
npm run build
npm run integrity:prepare
```

Der vollständige Root-Build muss abgeschlossen sein: einschließlich Prisma-Generierung, aller Workspace-Builds und des nach `apps/backend/public/system` gestagten Frontends. Auch die endgültigen Abhängigkeiten müssen bereits installiert sein. Der letzte Buildschritt löst reguläre Hardlinks in den Abhängigkeiten durch bytegleiche, eigenständige Dateien auf. Das berücksichtigt insbesondere die normale esbuild-Installation. Die Startprüfung repariert keine Links und weist Hardlinks weiterhin zurück; es entsteht dadurch keine Freigabe.

`integrity:prepare` schreibt ausschließlich `CORE-INTEGRITY.pending.json`. Es erzeugt keine Startfreigabe und lässt eine bestehende `CORE-INTEGRITY.json` unverändert. Die Ausgabe nennt unter anderem Status, Datei, Version und Anzahl der Einträge. Das optionale Quellarchiv enthält im Unterschied zum fertigen Signierpaket keine installierten Abhängigkeiten.

## Vorbereiteten Bestand signieren und prüfen

Im fertigen Signierpaket liegt die vorbereitete Referenz bereits vor. Beim eigenen Quellablauf entsteht sie durch den vorstehenden Build- und Prepare-Schritt.

Anschließend **einen** der beiden Signierwege verwenden. Mit dem vorhandenen verschlüsselten Bonni-Keystore:

```bash
npm run integrity:sign -- --keystore /srv/bonni-secrets/bonni.private.json --password-stdin --key-id bonni-release-set-01
```

Bei direktem Aufruf im Terminal wird das Passwort verdeckt eingelesen. Für automatisierte Abläufe kann es über den geschützten Standardeingabekanal eines Secretmanagers zugeführt werden. Es gehört weder in die Argumentliste noch in eine Umgebungsvariable, Quelldatei oder Beispieldatei.

Alternativ mit einer externen privaten Ed25519-Schlüsseldatei:

```bash
npm run integrity:sign -- --private-key /srv/bonni-secrets/release.pem --key-id bonni-release-set-01
```

Keystore beziehungsweise private Schlüsseldatei müssen außerhalb des Produktbaums liegen. Der Signierer verlangt eine reguläre Datei ohne Hard- oder Symlink, mit höchstens `0600` und passendem Eigentümer. Der aus dem privaten Schlüssel abgeleitete öffentliche Schlüssel muss exakt zur einkompilierten Release-Identität passen. Die Angabe der Schlüssel-ID allein reicht nicht aus.

Das Signieren ist derzeit nur auf POSIX-Systemen unterstützt. Unter Windows wird es abgewiesen, weil dieser Weg keine verlässliche ACL-Prüfung bereitstellt. Der für diese Lieferung vorgesehene Ablauf ist das Signieren auf dem endgültigen Linux-Runtime.

Der Signierbefehl baut oder kompiliert nichts. Er verlangt, dass der vorbereitete Payload exakt dem aktuellen Bestand entspricht, und prüft diesen nach dem Entsperren des Schlüssels erneut. Erst dann schreibt er das signierte Manifest atomisch. Er übernimmt keine veränderte Installation automatisch als neue Referenz.

Abschließend:

```bash
npm run integrity:verify
npm start
```

Für die drei npm-Befehle gibt es keinen frei wählbaren Produktstamm, Trustpfad, Freischalt- oder Skip-Schalter.

Nach dem Signieren können ein erneuter Build, `npm ci`, eine geänderte Abhängigkeit oder eine neue Prisma-Generierung den geschützten Bestand verändern. Solche Änderungen müssen wieder den bewussten Ablauf aus vollständigem Build, `integrity:prepare`, autorisiertem Signieren und `integrity:verify` durchlaufen. App-Integrationen, die Core-Abhängigkeiten oder den generierten Prisma-Client ändern, sind davon ebenfalls betroffen.

## Grenzen

Dieser Schutz ist eine lokale Softwareprüfung. Er erkennt Abweichungen gegenüber einem autorisierten, signierten Programmstand und verhindert deren regulären Start über die geschützten Einstiege. Er garantiert keine völlige Unveränderbarkeit eines vom Betreiber kontrollierten Rechners.

Wer Betriebssystem, Node-Laufzeit, Prüfer oder den laufenden Prozess selbst ersetzen beziehungsweise kontrollieren kann, kann auch die lokale Prüfung verändern. Die Software liefert keinen unabhängigen Nachweis gegen einen ausgetauschten Prüfer und schützt weder dauerhaft den Arbeitsspeicher noch alle zukünftigen Dateizugriffe nach der Startprüfung. Ein Rücksetzen des gesamten Programms auf einen älteren gültig signierten Stand wird ohne unabhängig geschützten Versionszustand ebenfalls nicht vollständig ausgeschlossen.

Installierter App-Code läuft weiterhin im Core-Prozess. Die Integritätsprüfung schafft keine Prozessisolation und macht App-Code nicht automatisch vertrauenswürdig. Datenprüfung, App-Freigaben, Berechtigungen und Backups bleiben eigenständige Aufgaben.

Diese Umsetzung betrifft die aktive Core-x-Linie. `migration/typescript` bleibt eine unveränderte Herkunftsreferenz; daraus folgt keine abgeschlossene Portierung in einen aktiven `main`-Core.
