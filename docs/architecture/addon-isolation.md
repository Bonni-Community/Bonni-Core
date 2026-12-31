# Bonni Core: begrenzte externe Add-on-Laufzeit V1

Quellstand vom 25. Dezember 2026. Dieser Abschnitt beschreibt die implementierte Grenze, keine allgemeine Freigabe sämtlicher vorhandenen Erweiterungen oder Docker-Zielsysteme. Die bestehende Core-Oberfläche und ihre Assets werden dafür nicht umgebaut.

## Herkunft und Ausführungsklasse

`apps/MODULE-EXECUTION-POLICY.json` gehört zum festen signierten Core-Inventar in `apps/backend/src/system/integrity/core-integrity.ts`. Die Modulwurzel des stabilen Installationsbestands bleibt von der unveränderlichen Core-Generation getrennt. Weder ein bekannter Modulname noch ein Manifestfeld, eine Registryzeile oder ein selbst ausgestelltes `verified`-Merkmal erteilt Vertrauen.

`apps/backend/src/platform/module-manager/security/module-execution-policy.ts` prüft Herkunft vor Installation, Datenbankclient-Vorbereitung und Entryimport. Unterstützt sind:

- Das ursprüngliche signierte App-/Addon-Envelope mit den vorhandenen Herausgeber- und Produktscopes, erneut geprüft gegen den Core-geschützten Trustbestand und die vollständige aktuelle Dateiinventur.
- Ein ausdrücklich geprüfter exakter Bundlepin im signierten Core-Policybestand: Modulschlüssel, Version, relativer Paketpfad, originale Entryschreibweise, alle Dateien und Baumhash.

Herkunft und Ausführungserlaubnis sind getrennt. Die ausgelieferte Policy enthält explizite Signerbindungen für vier Bonni-Apps; ihre Bundlepinliste bleibt leer. Eine sonst gültige Paketsignatur gewährt keine Ausführung im Coreprozess. Externe Pakete benötigen `metadata.externalRuntime` mit `bonni.external-addon/v1`, `metadata.database.mode: none` und dürfen weder Prisma-/Schemaassembly noch In-process-Provider verlangen. Unbelegte oder nicht unterstützte Altbestände bleiben gesperrt.

Der signierte Installer in `apps/backend/scripts/apps/app-installer.mjs` und sein Adapter `apps/backend/src/platform/module-manager/distribution/app-distribution.routes.ts` verwenden für die erste Aktivierung eine Core-interne WeakSet-/ALS-gebundene Installtransaktion. Das originale Envelope wird danach unter dem privaten Laufzeitzustand `module-provenance/<moduleKey>.json` erhalten. Rollback stellt den alten Nachweis vor erneuter Aktivierung des alten Pakets wieder her. Ein erneut vollständig verifiziertes identisches Archiv kann einen fehlenden alten Nachweis ergänzen, ohne Paketcode erneut auszuführen. Ein gespeicherter Archivhash allein genügt nicht.

`tools/prepare-module-execution-policy.ts` erstellt ausschließlich neue, unsignierte `.candidate.json`-Reviewdateien für einzeln benannte Paketpfade und Ausführungsklassen. Es führt keinen Paketcode aus, schreibt keine laufende Policy um und signiert oder installiert nichts. Konflikte mit vorhandenen Pins werden abgewiesen. Die unabhängige Paketprüfung und der bestehende Core-Signaturprozess bleiben erforderlich; beliebige Livebestände werden nicht automatisch freigegeben.

Nach dem normalen Corebuild ist das Werkzeug über `npm run modules:execution-policy -- <Argumente>` erreichbar. Es verwendet die kompilierten produktiven Prüfer. Die echte Linux-Abnahme startet mit `npm run test:addons:isolation`; fehlende OS-Funktionen sind dort Fehler, keine Skips.

## Laufzeit und Lebenszyklus

Die folgenden Pfade liegen unter `apps/backend/src/platform/module-manager/`:

| Bereich | Maßgebliche Datei und Verhalten |
| --- | --- |
| Entscheidung | `loader/module-runtime.service.ts`: Gate vor DB-/Codevorbereitung; ausdrücklich freigegebene First-Party-Pakete werden nach der Vorbereitung erneut vollständig geprüft. |
| First-Party-Codeabbild | `security/first-party-execution-image.ts`: Entry, CJS-Abhängigkeiten, generierter DBclient und Sidecars werden aus einer privaten vollständigen Hashkopie geladen. Nur der Core setzt außerhalb des Paketbaums die `node_modules`-/`backend`-Ancestorlinks auf seine eigene verifizierte Generation. |
| Externer Einstieg | `external-runtime/module-runtime.ts`: prüft den V1-Vertrag, erstellt Snapshot, wartet auf Readiness und veröffentlicht erst dann die Route. |
| Paketabbild | `external-runtime/package-snapshot.ts`: private verifizierte Kopie, Dateien schreibgeschützt, Verzeichnisse schreibgeschützt; keine Symlinks oder Hardlinks. Der veränderliche Installationsbaum wird nicht in den Worker eingebunden. |
| HTTP und Auth | `external-runtime/proxy.ts`: statische freigegebene Methoden/Pfade unter dem eigenen Modulnamespace, bestehende aktuelle Core-Anmeldung, Rollen/Profile und Erasure-Sperre vor dem Aufruf. |
| Transport | `external-runtime/host.ts` und `bootstrap.mjs`: gebundene JSON-Zeilen mit Generation, Nonce und Auftrags-ID; keine rohen Requests, Core-Sitzungstoken oder Coreobjekte. |
| Prozessgrenze | `external-runtime/linux-sandbox.ts`: verbindlicher OS-Preflight und frische Sandbox pro Aufruf, einschließlich Readinessprobe. |
| Widerruf | `external-runtime/runtime-registry.ts` und `frontend-state.ts`: auch noch unveröffentlichte Starts werden verfolgt; Deaktivierung und Serverende müssen den Prozessdrain bestätigen. |

V1 bietet ausschließlich deklarierte HTTP-Operationen mit JSON- oder Textkörpern. Der produktive Broker ist leer; angeforderte Fähigkeiten werden abgewiesen. Es gibt keine generische Prisma-, Datei-, Netzwerk-, Provider-, PDF-/OCR- oder Shellfreigabe. Bereits deklarierte Abhängigkeiten öffnen keinen zusätzlichen Port.

Auch im erlaubten First-Party-Hauptprozess genügt ein späterer Recheck nicht: Bereits die DBvorbereitung kann einen generierten Client importieren. Deshalb verlangen `distribution/app-database-runtime.ts` und der Installationsadapter ein echtes intern ausgestelltes First-Party-Codeabbild statt eines beliebigen Livepfads. Der DBcache bindet neben dem Modellhash auch den Imagebaum. Der Cache ist an Coregeneration, Modul und Baumhash gebunden und bleibt prozesslang erhalten; Routerdeaktivierung löscht keine von Prisma oder ESM noch lazy benötigten Dateien. Die Paketstruktur, öffentliche Modulpfade und Core-CWD bleiben erhalten. Verzeichnislinks verwenden unter Windows Junctions; eine operative Windowsabnahme wird damit nicht behauptet.

Auch freigegebene First-Party-Pakete werden für Backend, CJS-Datenbankclient, dessen Abhängigkeiten und Frontend in `security/first-party-execution-image.ts` vollständig in eine private schreibgeschützte Kopie gebunden. Die Autorisierung besitzt eine nur vom tatsächlichen Policyprüfer ausgestellte WeakMap-Bindung; JSON-Daten können sie nicht ersetzen. Ausschließlich dieser Pfad erhält Core-eigene `node_modules`-/`backend`-Verzeichnisverknüpfungen außerhalb des Paketbaums. Externe Sandboxes erhalten sie nicht. First-Party-Code bleibt im Coreprozess und ist damit ausdrücklich keine fremde OS-Sandbox.

Die Kopie erhält die relative Paketstruktur einschließlich nativer Prisma-Bibliothek und Begleitdateien. Der Cache bindet Coregeneration, Modul, Version, Originalpfad und vollständigen Baumhash. Der Datenbankclientcache vergleicht zusätzlich diese Kopie; ein unveränderter Modellhash allein genügt nicht. Die Abbilder bleiben für verzögertes Nachladen von Prisma-Dateien während der Prozesslebensdauer erhalten. Sie erlauben maximal 10.000 Dateien, 512 MiB je Datei, 1 GiB je Paket und insgesamt 2 GiB beziehungsweise 64 Kopien je Prozess. Eine nicht bestätigte Fehlerbereinigung behält ihre Reservierung. Verfügbarer Speicherplatz und Bereinigung nach einem harten Hostabbruch gehören zur Zielsystemabnahme; die Grenzen sind keine Zusage verfügbaren RAMs oder Dateisystemspeichers.

Deaktivierung sperrt neue Arbeit und widerruft die Frontendveröffentlichung. Verbindungen und laufende Aufrufe werden beendet. Ein Snapshot wird erst nach bestätigtem Worker-/Namespaceende entfernt. Nicht bestätigte Starts bleiben verfolgt und verbrauchen weiter Kapazität; ein nicht belegter Drain darf keinen erfolgreichen Supervisorabschluss oder Datenbankabbau vortäuschen. Die globale Grenze von zwei Launches umfasst Reservierungen, Preflights und Worker gemeinsam. Drainversuche sind begrenzt und wiederholbar.

## Verbindliche Linux-Grenze und Budgets

Die aktuelle Implementierung unterstützt ausschließlich Linux x86-64 (`linux`/`x64`). Sie benötigt `bwrap`, `unshare`, `prlimit` und `ldd` aus festen Systemverzeichnissen, den laufenden Node-Interpreter und dessen überprüfte Bibliotheken. Andere Architekturen oder eine fehlende Funktion führen zu `MODULE_SANDBOX_UNAVAILABLE`.

Der Launcher verwendet Benutzer-, Netzwerk-, Mount-, PID-, IPC-, UTS- und Cgroup-Namespaces. Verbindlich sind insbesondere `--disable-userns`, `--assert-userns-disabled`, `--cap-drop ALL`, `--seccomp`, `--new-session`, `--die-with-parent`, `--clearenv`, `--info-fd`, schreibgeschützte Bindmounts und ein größenbegrenztes `/scratch`. Der Worker erhält keine geerbte Umgebung. Node läuft mit `--jitless`, `--no-addons` und begrenztem Heap. Die zusätzliche x86-64-Seccomp-Grenze untersagt unter anderem Netzwerk-Sockets, neue Prozesse und weitere Namespace-/Mountoperationen; benötigte Threads bleiben begrenzt möglich. Das ist eine OS-Grenze, keine behauptete JavaScript-Sprachsandbox.

| Budget | Aktueller V1-Wert beziehungsweise Grenze |
| --- | --- |
| Privater Snapshot | Maximal 10.000 Dateien, 16 MiB je Datei und 128 MiB insgesamt |
| HTTP-Transport | Höchstens 1 MiB; die deklarierte Route kann enger begrenzen |
| Auftragsfrist | Standardmäßig 5 Sekunden, zusätzlich Prozessabschlussprüfung |
| Node-Heap / virtueller Adressraum / Datenlimit | Standardmäßig 64 MiB / 2 GiB / 128 MiB |
| CPU / Dateigröße / offene Dateien / Prozessbudget | Standardmäßig 5 CPU-Sekunden / 8 MiB / 64 / 64 |
| Schreibbarer Scratchbereich | Standardmäßig 16 MiB, nach Auftragsende verworfen |

Diese Grenzen ersetzen keine gemeinsame cgroup-/Maximallastabnahme des Zielservers. Ein Childprozess allein und ein V8-Limit erfüllen die Isolation nicht. Fehlende Namespaces, Seccomp, Pflichtflags oder bestätigte Beendigung führen zur Verweigerung; ein ungeschützter Fallback existiert nicht.

Die getrennte First-Party-Kopie erlaubt native Prisma-Engines oberhalb des externen Dateilimits: höchstens 512 MiB pro Datei, 1 GiB pro Image und 2 GiB beziehungsweise 64 Images pro Coreprozess. FD-Kopien lesen nur die authentifizierte Dateigröße mit kleinem Puffer und prüfen Hash, EOF und Dateistatistik. Nicht bestätigte Bereinigung gibt reserviertes Budget nicht frei. Diese Hauptprozessklasse ist keine zusätzliche Sicherheitsgrenze gegen bereits ausdrücklich vertrauenswürdigen Corecode.

## Frontendgrenze

`frontend/module-frontend-runtime.ts` authentifiziert auch Frontendpakete. Für externe Pakete liefern `frontend/external-frontend-policy.ts` und `external-runtime/frontend-state.ts` ausschließlich veröffentlichte Snapshotassets unter `/feature-modules/<kind>-<slug>`. Die Antwort-CSP erzwingt `sandbox allow-scripts` ohne `allow-same-origin`; direkte Netzwerkzugriffe, Worker und fremde Frame-/Formularziele sind gesperrt. Der bestehende opaque RPC-Vertrag muss den eigenen Backendnamespace und dessen erlaubte Methoden/Körpergrößen abbilden. Ungeprüfte Runtimeeinträge werden auch aus öffentlichen Metadaten entfernt. Laufende Assetantworten werden beim Widerruf geschlossen.

First-Party-Frontendautorität wird erst mit dem erfolgreichen Route-Commit veröffentlicht. Fehlgeschlagene oder abgebrochene Starts widerrufen ihre eigene Generation. Die bisherige Ausnahme für gehashte statische First-Party-Dateien nach Deaktivierung bleibt aus der verifizierten Kopie erhalten; HTML-/öffentliche-/Mitgliedereinstiege benötigen weiterhin Aktivstatus und passende Laufzeitfreigabe. Änderungen an der ursprünglichen Paketdatei werden darüber nicht ausgeliefert.

## Docker-Audit und verbleibende Betriebsentscheidung

`deploy/core-x/Dockerfile` enthält derzeit keine explizite Installation von `bubblewrap`, `util-linux` und `libc-bin`. Benötigt werden daraus insbesondere `bwrap`, `unshare`, `prlimit` und `ldd`; ihre tatsächliche Verfügbarkeit und alle oben verwendeten Flags sind im fertigen Image zu prüfen. Lokal vorhanden waren beim Audit Bubblewrap 0.12.0, util-linux 2.41.5 und Node 24.24.0. Das ist kein Nachweis für das Dockerimage.

`deploy/core-x/compose.yaml` behält UID/GID 1000, schreibgeschütztes Root-Dateisystem, `cap_drop: ALL` und `no-new-privileges`. Es enthält keine besondere Namespace-/Seccompfreigabe. Das dokumentierte Docker-Standardprofil beschränkt unter anderem Namespaceerzeugung, `unshare`, `setns`, `mount` und `pivot_root`. Deshalb würde allein das Ergänzen eines Pakets noch keinen funktionsfähigen verschachtelten Host belegen. Kernel-Usernamespacepolitik und LSM-Regeln sind zusätzlich am Zielsystem zu berücksichtigen.

Eine geprüfte Deploymententscheidung steht separat aus. `privileged`, `CAP_SYS_ADMIN`, `seccomp=unconfined` oder abgeschaltete Pflichtprüfungen sind keine akzeptierten Ersatznachweise. Bis zu einer belegten kompatiblen Laufzeit bleibt externe Ausführung geschlossen. Dieser Audit ändert weder Dockerdateien noch laufende Systeme und behauptet keinen Dockerbuild oder Live-Deploy.

Die bestehenden Core-Compose-Dienste begrenzen `/tmp` auf 512 MiB. Das ist kleiner als die maximal zulässige First-Party-Kopienreserve. Die konkrete Paketkombination, privater Kopienspeicher und Platzüberwachung müssen deshalb vor der Betriebsfreigabe gemeinsam geprüft werden. Der neue OS-Lasttest benötigt zusätzlich einen C-Compiler für seine begrenzte synthetische Threadfixture; der produktive Launcher benötigt diesen Compiler nicht.

Primärquellen des Audits: [Debian-Bubblewrap-Paket](https://packages.debian.org/bookworm/bubblewrap), [Debian-bwrap-Handbuch](https://manpages.debian.org/bookworm/bubblewrap/bwrap.1.en.html) und [Docker-Seccomp-Dokumentation](https://docs.docker.com/engine/security/seccomp/). Die Debian-Paketquelle nennt für Bookworm/amd64 zum Auditzeitpunkt `0.12.0-1~deb12u1`; für eine Veröffentlichung sind tatsächliches Image, Distributionsrevision und vorhandene Pflichtfunktionen maßgeblich.

Gezielte Quelltests liegen unter `tests/module-execution-provenance.test.ts`, `tests/prepare-module-execution-policy.test.ts`, `tests/external-addon-*.test.ts`, `tests/module-entry-containment.test.ts` sowie `apps/backend/tests/core-loader-review03.test.mjs`. Die echte OS-Grenze hat einen eigenen Prüfeinstieg `tools/test-addon-linux-isolation.ts`. Gesamtintegration, Browser-/Zielsystemabnahme und konkrete Releasekombinationen werden getrennt mit ihrem tatsächlich abgeschlossenen Ergebnis dokumentiert.
