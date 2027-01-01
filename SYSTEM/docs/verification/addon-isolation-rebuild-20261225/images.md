# Image-Lebensdauer, Parent-Policy und Laufzeitprobe

Neu implementiert auf dem gesicherten Quellstand `8cb83f464f6515e97a4c16bff5ebd5f722e0fd45`. Die früher verlorenen Quellstände wurden nicht wiederhergestellt; die nachstehenden Ergebnisse stammen aus erneuten Ausführungen dieses Rebuilds.

Die zentrale Image-Verwaltung reserviert vor asynchronem Anlegen/Kopieren, trennt 2 GiB First-Party- und 512 MiB Fremdcode-Budget und sperrt neue Vorbereitungen synchron beim Shutdown. Eine Löschung zählt erst nach bestätigter Abwesenheit des eigenen Verzeichnisses. Fehler behalten Lease und Budget; fehlgeschlagene Löschungen sind wiederholbar. Konfigurierte Roots müssen kanonisch, symlinkfrei, mit eigener UID/GID und Modus 0700 vorliegen. Jede Store-Instanz besitzt nur ein frisches Prozessverzeichnis und prüft dessen inode/dev; fremde Generationen werden nicht durchsucht oder bereinigt.

First-Party-ESM/CJS-Graphen und lazy Prisma-Reader behalten ihre privaten Dateien bis zum abschließenden Laufzeit-/Datenbankdrain. Der Enddrain wartet zusätzlich auf bestätigte Sandbox-Beendigung. Das Kernel-Reaping wird nach Monitor-close bis zur bisherigen Drei-Sekunden-Grenze alle 10 ms über PID/starttime bestätigt. Ein Zombie und fehlende Namespace-Metadaten ergeben keinen Beendigungsnachweis. Ein erfolgreicher Preflight bestätigt diesen Nachweis ebenfalls vor der nächsten Workerreservierung.

Die Docker-Parent-Policy akzeptiert nur den expliziten Namen `bonni-core-addons-v1`, UID/GID 1000, sämtliche fünf Capability-Sets null, NoNewPrivs 1, Seccomp 2 und die exakte erzwungene AppArmor-Zeile. Die mit dem Profilgenerator abgeglichenen 14 Schreib- und 12 Lesesperren werden durch tatsächliches Öffnen ohne Lesen/Schreiben/Trunkieren geprüft.

`runAddonRuntimeProbe()` verwendet ausschließlich ein selbst erzeugtes synthetisches Paket, Sentinel und Sidecar. Der echte Host/Bootstrap und Linux-Launcher prüfen 17 Eigenschaften einschließlich tatsächlicher Buffer/SAB-/CPU-/Datei-/tmpfs-Grenzen. Eine installierte native Prisma-Engine wird aus einer privaten Kopie geladen; es wird kein Client konstruiert und keine Datenbank geöffnet. Die Ausgabe enthält nur feste Schemanamen, Profilwerte, Boolean-Checks und feste fehlgeschlagene Checknamen.

| Neu ausgeführter Befehl | Ergebnis |
| --- | --- |
| `node --import tsx --test tests/module-image-root.test.ts tests/external-addon-snapshot.test.ts tests/addon-parent-policy.test.ts tests/external-addon-launch-drain.test.ts` | 26 bestanden, 0 Fehler, 0 Skips |
| `node --import tsx --test tests/first-party-execution-image.test.ts` | 9 bestanden, 0 Fehler, 0 Skips; Backend-Teilbuild davor erforderlich |
| `node --import tsx --test tools/test-addon-runtime-probe.ts tools/test-addon-linux-isolation.ts` | 15 bestanden, 0 Fehler, 0 Skips: 13 echte Linux-Nachweise plus 2 Probe-Tests |
| direkte `runAddonRuntimeProbe()`-Ausführung | `ready:true`, `profile:native`, alle 17 Checks wahr, `failedChecks:[]` |

Die Sourceprüfungen decken falschen Löschungserfolg, wiederholbare Löschfehler, getrennte Budgets, asynchrone Vorbereitung, Seal, fremde Generationen, unverfolgte Dependency-Symlinks sowie ersetzte Image- und Prozessverzeichnis-Inodes ab. Die echten Kerneltests enthalten keine Capability- oder Plattform-Skips. AST-Tests ersetzen nur OS-Primitiven für deterministische Buchführungs-/Fehlerfälle und werden nicht als Kernelbeweis gewertet.

Ein zusätzlicher Tests-Typecheck meldete ausschließlich das zu diesem Zeitpunkt noch fehlende `apps/api/dist/config/runtime.config.js`; die neuen Image-/Probe-Dateien hatten nach dem Strict-Optional-Fix keine Typmeldungen. Der abschließende Gesamtbuild und die gesamte Testsuite werden zentral durchgeführt. Eine echte Docker-/AppArmor-Zielabnahme ist mit diesen nativen Ergebnissen nicht nachgewiesen und bleibt gesondert erforderlich.

## Ergänzung nach unabhängigem Shutdown-Review

Die bisherige Modulqueue schützt Hub-Automatik und bereits eingelassene Modulladevorgänge. Der gesamte Serverbootstrap war jedoch noch nicht im Enddrain enthalten: Seed und die gebündelte Messenger-Provisionierung können außerhalb dieser Queue Datenbankarbeit fortsetzen. Außerdem gibt `HttpSurface.listen()` seinen Node-Server zurück, bevor die native Nest-/Fastify-Initialisierung tatsächlich lauscht. Ein früher `ERR_SERVER_NOT_RUNNING` war dafür noch kein endgültiger Beendigungsnachweis.

`run-server.ts` verfolgt deshalb den vollständigen Bootstrap und die tatsächlichen Listener-Callbacks. Nach dem Shutdown-Flag werden keine weiteren Listener aufgerufen und weder READY noch neue Hintergrundstarts ausgelöst. Ein bereits begonnener nativer Listenerstart wird bei seinem verspäteten Callback sofort bestätigt geschlossen. Vor Prisma-/Image-Enddrain und Supervisorbestätigung müssen die gesamte Startuparbeit und alle nativen Starts beendet und alle Listener erneut geschlossen sein. Ein fehlgeschlagener verspäteter Listenerdrain bleibt eine Sperre und blockiert Bestätigung/Exit. Ein normaler Startupfehler kann die eigene Shutdownbarriere nicht auf sich selbst warten lassen.

Die Parent-Policy prüft zusätzlich sämtliche numerischen `cpuN`-Verzeichnisse unter `/sys/devices/system/cpu`: Das jeweilige `thermal_throttle` muss beim reinen read-only/nonblocking/no-follow Öffnen verweigert oder abwesend sein. Die 12/14 statischen Inventare bleiben unverändert. Unlesbare CPU-Enumeration verweigert die Parent-Abnahme; es werden keine Inhalte gelesen.

Neu ausgeführt: `node --import tsx --test tests/server-startup-shutdown.test.ts tests/module-runtime-shutdown.test.ts tests/addon-parent-policy.test.ts` mit **20 bestandenen Tests, 0 Fehlern, 0 Skips**. Sechs neue Startupfälle führen die echten Produktionsfunktionen aus und sperren nur externe I/O: Seed, tatsächliche Messenger-Settings-Provisionierung, Plattformvorbereitung, bereits laufender nativer Listenerstart, Startupfehler und fehlgeschlagener später Close. Sie belegen insbesondere keine Datenbankfreigabe oder Supervisorbestätigung vor dem Enddrain. Der Parent-Test führt die echten Policyfunktionen mit kontrollierten FS-Primitiven aus; er ist kein Ersatz für die weiterhin separate Docker-/LSM-Zielabnahme. Während der zentral laufenden Integration wurden keine erneuten OS-/CPU-Proben gestartet.
