# Bonni Core – Add-on-Isolation: lokaler Prüfstand

Stand: 25. Dezember 2026. **Lokale Umsetzung abgeschlossen und geprüft; die Betriebsfreigabe bleibt offen.** Quellbasis: `8cb83f464f6515e97a4c16bff5ebd5f722e0fd45`. Der genaue Liefercommit und die Wiederherstellung stehen im CHECKPOINT des Quellpakets. Dies ist ein Quell- und Prüfpaket, kein signiertes Installationspaket.

## Umsetzung

- Neue Installations-, Lade- und Bildvorbereitungsaufträge werden beim Abschalten synchron gesperrt. Bereits laufende Arbeit endet vor Prisma-Freigabe, Bildlöschung und erfolgreicher Supervisor-Bestätigung.
- Generationen werden nach asynchroner Vorbereitung erneut geprüft. Nicht veröffentlichte Registrierungen werden ebenfalls bereinigt. Fehlgeschlagene First-Party-Bereinigung sperrt das Modul bis zum Prozessneustart; auch Ablehnungen mit `undefined`, `null` oder `false` bleiben Fehler.
- Der gesamte Serverstart und bereits begonnene Nest-/Fastify-Listenerstarts sind verfolgt. Nach einem Stopp entstehen keine verspäteten Listener, READY-Meldungen oder Hintergrundstarts. Ein nicht bestätigtes Schließen verhindert die erfolgreiche Abschaltbestätigung.
- Private, prozessbezogene Paketbilder haben feste Budgets und Besitz-/Inode-Prüfungen. First-Party-Bilder bleiben für ESM und native Prisma-Leser bis zum Enddrain erhalten. Fremde Prozessgenerationen werden nicht automatisch gelöscht. Fehlende Namespace-Metadaten und Zombies gelten nicht als bestätigtes Prozessende.
- Fremde Add-ons verwenden die vorhandene authentifizierte Linux-x64-Prozessgrenze mit HTTP/IPC und ohne direkte Datenbank-/Providerports. First-Party-Module bleiben gemäß Bauplan im Core-Prozess; sie erhalten dadurch keine zusätzliche Betriebssystem-Sandbox.
- Docker enthält gepinntes Bubblewrap 0.12.0, begrenzten ausführbaren Bild-Tmpfs und explizite AppArmor-ABI3/ABI4-/Seccomp-Profile. Der geschützte Probeaufruf verzweigt vor Umgebungsdateien, Geheimnissen und Datenbanken. Installer, Wartung, Offline-Smoke und Publisher verlangen einen echten, zum exakten Image gehörenden Hostnachweis und bestätigte Probecontainer-Bereinigung.

## Neu ausgeführte Endprüfungen

| Prüfung | Ergebnis |
| --- | --- |
| Vollständiger Build einschließlich Prisma, Seed und Frontend | bestanden |
| Strenger Workspace- und Test-Typecheck | bestanden |
| Signierte Core-Unit-Prüfung | 802 bestanden, 1 Umgebungsskip |
| Frontend | 337/337 |
| Mirror-Journal | 15/15 |
| Signierte Integration mit eigener PostgreSQL-Testdatenbank | vollständig bestanden |
| Add-on-HTTP / Backendregressionen | 44 bestätigte Schritte / 72 Tests |
| Core-HTTP-/Browser-Prüfungen | 284 bestätigte Schritte |
| Rechte-/Integrationsprüfungen / Notfallbetrieb | 65 / 14 bestätigte Schritte |
| Geschützter kompilierter Runtime-Probeaufruf | alle 17 Kontrollen; negative Profil-/Argumentfälle bestanden |
| Tatsächliche native Linux-Isolation | 13/13, kein Skip |
| Finanzmigration / Finanz-Upgrade | 12/12 und 27/27 |
| Portable CI-/Deployment-Verträge | 27/27; Shellsyntax bestanden |
| AppArmor-ABI3 und ABI4 | offline ohne Parserdiagnostik kompiliert; keine Kernelabnahme |
| Dateierhaltung | 418 Frontend-, 1727 Herkunfts- und 31 Prisma-Dateien sowie Lockfile unverändert |

Der eigenständige normale Start war nach 5444 ms bereit, der Kandidatenstart nach 5613 ms. Beide erfüllten die bestehende Akzeptanzschleife ohne Verlängerung. Die zusätzliche Diagnose akzeptiert verspätete Starts nicht nachträglich.

Die Integration verwendet synthetische Fixtures und eine wegwerfbare lokale Testdatenbank. Sie kontaktiert keine Produktivsysteme. Insbesondere weist die Stüberl-Handshake-Negativprobe absichtlich eine unvollständige Antwort zurück; sie belegt keine produktive Kombination realer App-Pakete.

## Offene Abnahme und bestehende Grenzen

1. Echte Docker-/AppArmor-Kernelabnahme auf einem geeigneten Linux-Host. In dieser Umgebung fehlen Docker, der Docker-Socket und AppArmor-Securityfs. Synthetische Daemon-/Kerneladapter der portablen Tests ersetzen diesen Nachweis nicht.
2. Windows-Abnahme der betroffenen First-Party-Lebenszyklen. Die externe Sandbox ist derzeit Linux-x64-spezifisch und lehnt nicht unterstützte Umgebungen ab.
3. Ein bestehender Unit-Test für den privaten Callback-Socket konnte wegen verbotenen AF_UNIX-Binds nicht laufen. Seine Linux-Abnahme bleibt offen.
4. Historische Git-Prüfungen: `verify:baseline` scheitert am fehlenden Commit `4e6b5fc33834d8944d944cd0505bd5d03583040f`; `sync:check` am fehlenden Commit `bb2affd65fa8d95c5e6c928b9ce1f8c11c4005af`. Beide fehlen in 25 lokalen Git-Objectstores und sind über den exakten Remote-Fetch nicht verfügbar. Die Prüfreferenzen und Validatoren wurden nicht vorgezogen oder gelockert. Die separate Byte-Erhaltung ist belegt, ersetzt aber keinen Git-Abstammungsnachweis.
5. Das bestehende Typinventar bleibt bei `fullyTyped=false`, 564 expliziten `any` und 277 aktiven JavaScript-Dateien. Die konfigurierte strenge Typprüfung ist grün; vollständige Typbereinigung ist kein Ergebnis dieses Auftrags.

## Anschließend: Hub

Hub wurde in diesem Auftrag nicht verändert. Vor seinem Umbau wird der aktuelle Hub-Quellstand zusammen mit den Verbrauchern StüberlApp, Hocket und Works gelesen. Hub bleibt eigenständig. Seine Providerverträge `hub.products/v2`, `hub.tree/v1` und `hub.inventory/v1`, die Berechtigungen, Lagerbewegungen und bestehenden Oberflächen bilden die Grundlage. Danach werden die Anbindung an die neue Core-Architektur und Zod/OpenAPI-Verträge umgesetzt und gemeinsam mit den Verbrauchern geprüft.

Es wurde nichts produktiv installiert, auf GitHub übertragen oder veröffentlicht. Die freigegebene Veröffentlichung bleibt ein eigener Schritt.

Die maßgeblichen Endnachweise sind `validation.json` und die Dateien mit Präfix `final-`. Zusätzlich enthaltene Zwischenläufe dokumentieren den Arbeitsverlauf und ersetzen diese Endnachweise nicht.
