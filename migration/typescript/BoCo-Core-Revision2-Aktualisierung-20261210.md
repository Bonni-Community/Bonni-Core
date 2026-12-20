# BoCo: Bonni Core auf Strukturrevision 2 aktualisiert

Stand: 10. Dezember 2026. Umstellung abgeschlossen um 15:13:27 Uhr (Europe/Berlin).

Die Hauptinstallation `bonni-core` läuft mit dem aus der bereinigten Revision 2 neu gebauten Backend und Frontend. Die Datenbank, der vorhandene Admin-Zugang und das separat eingebundene Serververwaltungs-Modul wurden erhalten. Docker meldete bei der Nachkontrolle „healthy“, ohne automatischen Container-Neustart. Die getrennte Testkopie wurde nach erfolgreicher Prüfung gestoppt; ihre Nachweise bleiben erhalten.

## Herkunft und Kennzeichnung

Quelle ist das Archiv **Bonni-Projektordnerstruktur-20261210-Revision2.zip** aus dem Chat „Dateistruktur Bereinigen“. Es wurde kein neuer GitHub-Stand eingespielt.

- SHA-256 des Originalarchivs: `f1a25845fb7aa6e156493be07be28f3c981a8170a2a4e7918c428e851b46a748`
- Core-Paketversion: weiterhin **0.1.22**, entsprechend der Revision 2.
- Eindeutiger Image-Tag: `bonni-core:0.1.22-struktur-r2-f1a25845fb7a`
- Laufendes Image: `sha256:79c381746d37fbfa1be1f5380debded567955bcc66a4330705c4e87ae689eee2`
- Build-Metadaten im Container: `/app/BOCO-BUILD.json`.
- 1.721 Quelldateien aus `SYSTEM/backend`, `SYSTEM/frontend` und der App-Vertrauenskonfiguration wurden im Build-Kontext anhand ihrer Prüfsummen verifiziert.

Dies ist ein lokaler Entwicklungsbuild für BoCo, kein signiertes Release. Die vorhandenen Node-22.23.1- und PostgreSQL-16.14-Binärdateien des bisherigen Images wurden als Basis übernommen; Backend und Frontend wurden aus dem bereinigten Quellcode und dessen Lockdateien neu gebaut.

## Beim Paketieren korrigiert

1. Die übernommene Docker-Ausschlussliste blendete Testdateien aus. Der erste Build hatte deshalb null Tests ausgeführt. Die Testdateien wurden für die Build-Stufen wieder einbezogen und die Tests erneut ausgeführt. Sie werden nicht in das fertige Laufzeit-Image kopiert.
2. TypeScript kopierte die nativen `.mjs`-Dateien unter `src/system/update-runner` nicht nach `dist/system/update-runner`. Dadurch fehlte beim ersten Start `build-authorization.mjs`. Die Laufzeitdateien werden nun vollständig an den erwarteten Ort kopiert. Danach startete die Testkopie erfolgreich.

Das Originalarchiv bleibt unverändert. Die separate Build-Konfiguration hält diese beiden Anpassungen fest.

## Prüfungen und Ergebnis

| Prüfung | Ergebnis |
| --- | --- |
| Frontend-Tests | 22 bestanden, 0 fehlgeschlagen |
| Backend-Tests | 56 bestanden, 0 fehlgeschlagen; 13 Datenbanktests ausdrücklich übersprungen |
| Frontend-Build, Backend-Build, Prisma-Client und Seed-Typprüfung | erfolgreich |
| Lizenzinventare und Frontend-Build-Nachweis | erstellt und geprüft |
| Getrennte Testkopie mit gesichertem Hauptdatenbestand | 16 von 16 Prüfungen bestanden |
| Reguläre Passwortanmeldung eines ausschließlich in der Testkopie angelegten Testkontos | HTTP 200 |
| Geschützter Modulstatus nach Anmeldung, auch nach erneutem Neustart | HTTP 200; Serververwaltung geladen |
| Hauptinstallation nach Umstellung | 16 von 16 Prüfungen bestanden |
| Hauptcontainer und separater Serververwaltungscontainer | healthy |

Die jeweils 16 Prüfungen umfassen Quellnachweis, native Laufzeitdatei, Installationszustand, erhaltene Konten und Passwort-Hashes, Tabellenbestand, Modulregistrierung, den nicht privilegierten Datenbankbenutzer, Zugriff auf den Datenschutzbereich, Betriebsbereitschaft, inaktiven Notlauf, HTML-Startseite, referenzierte JavaScript-/CSS-Dateien, die geschützte Modulroute und die ausgelieferte Serververwaltungs-Oberfläche.

In der Hauptinstallation verbleibt genau ein Konto. Das bisherige Passwort wurde nicht zurückgesetzt. Testkonten und Testdaten wurden nicht in die Hauptinstallation übernommen. Der Tabellenbestand blieb bei `core: 101`, `privacy: 6`, `people: 8`, `organization: 5`. Das Add-on `addon.bonni-network` blieb in Version `0.0.1-dev.3` aktiviert und wurde beim Start geladen.

## Sicherung und Rückkehrmöglichkeit

Vorherige Installation: `/var/backups/bonni-core/20261210-vor-strukturrevision2`.

| Sicherung | Größe | SHA-256 |
| --- | --- | --- |
| `database.dump` | 305.537 Byte | `94dffcaafac52f1f84a2ba4bcc26b2fbf67f0a975256dba470060472153416e0` |
| `daten.tar` | 73.164.800 Byte | `8b69a43e27b7d0f28cf477f3e3c4cd9f4dfb9cef4f8e040add7da26ba291b17f` |

Der Datenbankdump wurde mit `pg_restore --list` auf Lesbarkeit geprüft. Das Datenarchiv wurde bei kurz gestopptem Hauptcontainer erstellt; nur der flüchtige Unix-Socket der Serververwaltung wurde ausgelassen. Compose-Konfiguration, Installationszustand und Serververwaltungs-Modul wurden separat gesichert. Eine vollständige Rücksicherung auf ein neues System wurde in diesem Arbeitsschritt nicht durchgeführt.

Das alte Image wurde behalten: `sha256:f6da1e2cb52cc098706296c349bd56da016f5c1a12b312dc72f319a98a5160f3`. Der Umstellungsprozess hätte bei fehlgeschlagenen Abschlussprüfungen die vorherige Compose-Konfiguration wieder aktiviert. Eine solche Rückkehr war nicht erforderlich.

Prüfprotokolle, Build-Konfiguration und Umstellungsskript liegen auf BoCo unter `/var/backups/bonni-core/20261210-strukturrevision2-ergebnis`. Weitere Arbeitsprotokolle befinden sich unter `/var/lib/bonni-core-revision2-20261210`.

## Erhaltene Einbindung

- Hauptdaten: `/var/lib/bonni-core/daten` nach `/bonni-data`.
- Serververwaltung: bestehender, nur lesbarer Modul-Mount aus `/var/lib/bonni-serververwaltung/module`.
- Core-Port weiterhin ausschließlich `127.0.0.1:4000`; keine neue öffentliche Freigabe.
- Datenbank nicht öffentlich veröffentlicht. Ports, Mounts und Container-Sicherheitsoptionen stimmen mit der vorherigen Installation überein.

## Grenzen und offener Diagnosepunkt

Bei der Protokollkontrolle um 15:17:47 Uhr wurde eine einzelne Startmeldung vom 10. Dezember, 15:13:25 Uhr beobachtet: `[Ausgabe ausgelassen] { code: 'CORE_ERROR' }`. Der Core kürzt diese Diagnose selbst; ihr Ursprung ließ sich aus den verfügbaren Protokollen nicht eindeutig zuordnen. In diesem Beobachtungszeitraum trat sie nicht erneut auf. Betriebsbereitschaft, Datenbankzugriff und die geprüften Oberflächen funktionierten. Der Stand wird deshalb als erfolgreich aktualisiert, aber nicht pauschal als fehlerfrei bezeichnet.

Die 13 übersprungenen Datenbanktests gelten nicht als bestanden. Die Prüfung deckt nicht sämtliche Geschäftsabläufe aller Apps ab. Die normale Anmeldung wurde in der getrennten Kopie geprüft; die Hauptinstallation wurde mit erhaltenem Admin-Passwort überprüft, ohne dessen Passwort zu ändern. Automatische signierte Core-Releases und die automatische App-/ZIP-Aktualisierung wurden durch diese manuelle Core-Umstellung nicht vollständig geprüft oder repariert.
