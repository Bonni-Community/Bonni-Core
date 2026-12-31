# Bonni Core 0.1.24 – tatsächlicher Release-Stand am 31.12.2026

Dieser Zweig ist ein Entwicklungs- und Releasekandidat. Er ist noch keine veröffentlichte, signierte oder auf Verein installierte Version. Das bisherige offizielle Core-Release bleibt 0.1.23.

## Enthaltener Stand

- Authentischer Managed-Core vom 26.12. mit dem geprüften nativen Modul-Delta vom 29.12.; alle sechs Workspaces sind auf 0.1.24 gebunden.
- Tatsächlicher Native-Modulport für die aktuelle StüberlApp 0.0.6, Delegate-Grenzen 512, Hub-Produzent und begrenzte Prüfung seines modularen Runtime-Einstiegs.
- Veröffentlichte Versionsreihenfolge und öffentliche Dienstverträge bleiben erhalten. Die ursprünglichen öffentlichen Verbraucher werden im separat signierten, kurzlebigen Test-Core geprüft.
- Eng begrenzte Vereinsmigration für den bisherigen DEV43-Stand, mit getrennten Root-/UID1000-Aufgaben, beobachteten Datenbankbindungen und signiertem Hostplan. Die normale Versions- und Signaturprüfung erhält keine allgemeine Ausnahme.

## Tatsächlich abgeschlossene lokale Prüfungen

- Vollständiger abschließender Core-Bau und Workspace-/Testtypprüfung bestanden (core-final-source-build-types.log, Exit 0).
- 45 PostgreSQL-18-Prüfungen des Übergangsadapters, 46 Offline-Grenzprüfungen des Hostwerkzeugs und 39 gezielte Root-/Vertragsprüfungen bestanden ohne übersprungene Fälle.
- Originale vier Core-SQL-Operationen und der originale App-Schema-Upgradeweg wurden an echten temporären PostgreSQL-Datenbanken einschließlich Wiederholung geprüft.
- Der ursprüngliche vollständige Unit-Lauf erfasste 1.157 Fälle (1.150 bestanden, sechs Fehler, ein lokaler Umgebungsskip); alle sechs Fehler sind inzwischen mit unveränderten fachlichen Assertions gezielt behoben. Die vollständige Wiederholungsprüfung läuft separat.
- Der sichere geschlossene x-Bundle-Lebenszyklus bestand 52 gezielte Lifecycle-/Sicherheitsfälle; die ursprünglichen Gourmet-/Ressort-Verbraucher bestanden im regulär signierten, kurzlebigen Test-Core. 16 Updatefälle und 42 Native-Adapter-/Rollbackfälle bestanden. Eine verbleibende CI-spezifische USB-Integritätsabweichung erhält eine begrenzte Soll-/Ist-Diagnose und bleibt bei Auftreten gesperrt.
- Die Runtime-/Source-Workflowdateien wurden mit actionlint 1.7.12 geprüft. 14 Source-/Container-/PR-Helfertests und die zwei unveränderten Versionsreihenfolgetests bestanden.

Ein bestandenes Einzelpaket oder ein alter Prüfbericht ist keine vollständige Abnahme dieses Commits. Die GitHub-Prüfergebnisse und die noch offenen Punkte sind getrennt zu beachten.

## Noch offen vor Installation

1. Die vollständige aktuelle Core-Testserie und der gemeinsame frische Runtime-/Containerbau müssen für die fest gebundenen Git-Commits erfolgreich sein.
2. Die legitime öffentliche Masterfreigabe ADDON:HUB einschließlich tatsächlicher Schlüssel-ID fehlt. Produktionsschlüssel, Freigaben, Sequenznummern und Signaturen werden nicht erfunden. Der Benutzer signiert regulär mit seinem vorhandenen Bonni-Tresor.
3. Die echten vollständigen Vereinsmetadaten, ursprünglichen Owner-/ACL-/Definitionsdaten und die vollständige Dateiklassifikation müssen aus dem gesicherten Serverstand gebunden werden.
4. Die native Absenz-/OID-Wiederbindung, der originale Alt-Runtime-Probelauf nach tatsächlicher Rücksetzung und der vollständige Promotionadapter sind noch nicht abgenommen. Die CLI sperrt seal, promote und recover ausdrücklich, solange diese echten Voraussetzungen fehlen.
5. Der tatsächliche Linux-/Docker-/Namespace-Test und die vollständige native Sicherung/Rücksetzung müssen auf dem isolierten Vereinsklon erfolgen. Lokale PostgreSQL-Tests ohne pg_dump/pg_restore ersetzen diesen Nachweis nicht.

Vorhandene Vereinsdaten und Zugänge müssen übernommen werden. Eine frische Einrichtung ist nicht freigegeben. Test bleibt unverändert. Dieser Quellstand enthält keine produktiven Serverdaten, privaten Schlüssel oder Produktionssignaturen.

## Eigenständiges Installationspaket – Fortsetzung am 31.12.2026

Der Benutzer hat jetzt die Bereitstellung des richtigen Core-Installations-ZIPs auf GitHub beauftragt. Ziel ist das regulär signierte Linux-AMD64-Offlinepaket `64-Bit-Bonni-Core-v0.1.24-AMD64.zip` über `core-x-container.yml`; private Apps und Add-ons bleiben getrennte Pakete.

Die GitHub-Hauptprüfung des bisherigen Kandidaten `8041f2260438ea5c4c3966cd3595a9a19e858f1d` bestand Bau, Typen, Schnittstellen und PostgreSQL (Actions-Lauf 52926119765, Job 163857529998). Die zwei weiteren CI-Abbrüche betrafen die Bau-/Prüfumgebung: Dem schlanken Bubblewrap-Bau fehlte die ausdrücklich benötigte C-Laufzeitentwicklungsbibliothek; der separate Contracts-Workflow bereitete die bestehende Linux-Sandbox nicht vor. Die Korrektur ergänzt `libc6-dev` und verwendet im Contracts-Workflow dieselbe kanonische Sandboxvorbereitung und dasselbe AppArmor-Profil wie die erfolgreiche Hauptprüfung. Ein Meson-Fehler gibt zusätzlich seinen ursprünglichen Unterlog aus und behält seinen Fehlerstatus.

Diese x-spezifischen Bau-/CI-Korrekturen verändern weder Produktverträge noch Trustdateien oder den historischen main-Abgleich. Der neue gemeinsame Commit benötigt eigene erfolgreiche GitHub-Prüfungen. Der endgültige Runtimebau, die vorhandene lokale Release-Signatur sowie die echte Container- und Offline-Installerabnahme bleiben Pflicht.

Die fehlende separate Hub-Masterfreigabe und die noch offenen Vereinsdaten-/Restore-/Promotionnachweise betreffen die Installation der zusätzlichen Module beziehungsweise die Übernahme der bestehenden Vereinsinstallation. Sie werden durch das eigenständige Core-Installer-Release nicht als erledigt ausgegeben. Ein neues Core-ZIP führt keine Vereinsmigration durch.
