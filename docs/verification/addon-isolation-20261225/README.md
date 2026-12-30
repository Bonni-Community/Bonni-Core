# Bonni Core: lokale Abnahme der Add-on-Isolation

Abnahmedatum: 25. Dezember 2026. Vorheriger Checkpoint: `a0ba509bc891564286867ae41b06a9a1a8040cf0`.
Der neue finale Commit und Tree stehen im äußeren `CHECKPOINT.json`. Keine Releasefreigabe.

V1 trennt fremden Code durch eine verpflichtende Linux-x64-OS-Grenze. Das Paket wird vollständig
vor Ausführung authentifiziert und in einen privaten Readonly-Snapshot gebunden. Core-Anmeldung,
aktuelle Rechte, Erasure-Sperre und deklarierte HTTP-Grenzen bleiben außerhalb des Workers.
Der produktive Broker hat keine Fähigkeiten. Keine Core-Token, DBclients oder Hostverzeichnisse
werden an fremden Code weitergegeben. Frische Worker, begrenzte Frames, CPU-/Speicher-/Datei-/
Prozessbudgets und ein verifizierter Abschluss gehören zum Vertrag.

Freigegebene Bonni-Pakete bleiben im Coreprozess. Eine verifizierte private Kopie bindet auch
ESMentry, CJS-Datenbankclient, Abhängigkeiten, native Prisma-Bibliothek und Sidecars. Der Cache
beachtet den vollständigen Paketbaum. Die Frontendfreigabe erfolgt mit dem erfolgreichen Commit;
Abbruch und Fehler widerrufen ihre Generation. Die alte Hashasset-Ausnahme nach Deaktivierung
bleibt aus der geprüften Kopie erhalten. Kein veränderliches Original wird darüber veröffentlicht.

| Prüfung | Abgeschlossenes Ergebnis |
| --- | --- |
| Vollbuild, anschließender finaler Backendrefresh, Workspace-Typprüfung | Bestanden |
| Core-Tests | 763 Fälle: 762 bestanden, ein bestehender AF_UNIX-Skip, null Fehler |
| Frontend / Mirrorjournal | 337 / 15 bestanden |
| Reale Linux-Sandbox | 13/13, keine Skips; inklusive 128 fremder Threads, NPROC64 und verweigerter Limiterhöhung |
| Neue reale Add-on-HTTPabnahme | 44 Prüfungen; echte Admin-/Memberanmeldung, Parentgesundheit, Crash/Memory/Spin, Revoke/Reaktivierung und Manipulationsverweigerung |
| Bisherige Gesamtintegration | 71 Backendfälle, 284 HTTP-/Browserschritte, 65 Rechtechecks, 14 Notlaufprüfungen |
| Dateierhalt | 418 Frontenddateien, 1.727 Originalreferenzdateien, 31 Prismadateien, Lockdatei und zwei bisherige Domänendienste bytegleich |
| Typaudit | Exit0, vollständige TS-Quellabdeckung; 564 explizite `any`, 277 aktive JS-Datei(en), `fullyTyped=false` |
| Portzuordnung | 451 ursprüngliche Backendquellen, 1.237 erforderliche Ressourcen; Prüfer unverändert |

Die echten FP-Imagefälle laden auch eine 17.547.808 Byte große Prisma-Nativeengine nach Löschung
des Originals und prüfen einen DBclientwechsel trotz identischem Modellhash. Deaktivierungs-
und Faulttests verwenden daneben klar benannte synthetische Unitgrenzen; diese ersetzen keine
Herkunfts-/OS-Abnahme. `system/` enthält die erfolgreiche gemeinsame Integration, `unit/` die
abschließenden kompletten Unit-/Frontendphasen. Separat signierte temporäre Testdistributionen
und neue PostgreSQL-Datenbanken wurden verwendet; keine Produktionsschlüssel oder -daten.

Der erste komplette Unitlauf hatte zwei Fehler: eine Kollision zwischen parallelen Testprozessen
in derselben Logdatei und eine 300-ms-Testfrist einschließlich Prozessstart unter Last. Der
Prüfaufbau trennt jetzt Logwurzeln je Testdatei, begrenzt die Dateiparallelität auf vier und prüft
den tatsächlichen Timeout mit zwei Sekunden. Produktive OS-/Hostgrenzen und die Logprivatheits-
prüfung bleiben unverändert. Der fehlgeschlagene Lauf steht unter `intermediate-unit/`; kein
neuer Skip oder gelockerter Produktivcheck wurde als Ersatz eingeführt. Der vorangegangene
Integrationsprozess beendete sich regulär mit Exit0; die beobachtete Verzögerung wurde nicht
als nachgewiesener Produktionsfehler ausgegeben.

## Reproduktion

Node24, bestehende Lockdatei und die installierten Testabhängigkeiten verwenden:

    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm ci
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run build
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run typecheck:workspaces
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run test:addons:isolation
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run test:integration
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm test
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run verify:port
    SCARF_ANALYTICS=false DO_NOT_TRACK=1 CHECKPOINT_DISABLE=1 npm run types:audit
    node tools/inventory-native-migration.ts
    python3 docs/verification/addon-isolation-20261225/verify-preservation.py

Linux-OS-Abnahme benötigt die dokumentierten Namespace-/Seccompfähigkeiten sowie bwrap,
unshare, prlimit und ldd. Der C-Compiler wird nur für die synthetische Threadlastfixture benötigt.
Kein ungeschützter Fallback und keine OS-Skips. Chromium muss für den echten Browsernachweis
verfügbar sein. Der Policy-Reviewhelfer ist nach dem Build über
`npm run modules:execution-policy -- <Argumente>` erreichbar; er erzeugt ausschließlich neue
unsignierte Kandidaten und erteilt keine automatische Ausführungsfreigabe.

## Noch offene Grenzen

Die V1-Implementierung ist keine Freigabe beliebiger alter Apps oder Broker. Das vorhandene
Dockerimage installiert die benötigten Sandboxwerkzeuge noch nicht explizit und hat kein
abgenommenes Namespace-/LSM-Profil. Seine 512-MiB-tmpfs-Kapazität muss zusammen mit tatsächlichen
Paketkopien und Bereinigung nach hartem Hostabbruch geprüft werden. Keine privilegierten oder
unconfined Ersatzprofile wurden eingeführt. Windows-/Zielserver-/Control-Plane-Abnahme und
konkrete Paketkombinationen bleiben offen. Der kleine Workerbootstrap ist JavaScript und wird
nicht als vollständig TS-geprüfter Code ausgewiesen. Allgemeine cgroup-/RSS-/Maximallastabnahme
ist nicht durch RLIMITs ersetzt; die konkret getesteten Budgets stehen in der Architekturdatei.

527 aktive TS-Quellen, 336 Adapterdeklarationen in 56 Dateien und 70 native Deklarationen sind
kein vollständiger nativer Fertiggrad. Historische Gitgates enden unverändert mit Exit1, weil
alte Objekte fehlen. Der vorangegangene vollständige Restore wurde nicht erneut durchgeführt.
Frühere Prüfdateien im Hauptordner behalten ihren historischen Stand; maßgeblich für diese
Runde ist dieser Unterordner. Keine Installation, kein Push und keine Veröffentlichung.
