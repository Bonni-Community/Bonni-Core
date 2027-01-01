# Core-x: festes verwaltetes Docker-Updateprofil

Betriebsbefehle, Volume-Initialisierung, Installation, Wiederanlauf und isolierter
Docker-Abnahmelauf sind implementiert. Die Ausführungszulassung bleibt im Quellcode
gesperrt, bis der echte Docker-Lauf bestanden und seine Hashes geprüft wurden.
Es gibt keinen Umgebungs-Schalter zum Umgehen. Im Prüfstand beenden sich
`install.sh` und `start.sh` vor Docker-Aufrufen und Zustandsänderungen mit Status78;
Core-Rollen prüfen vor Argumenten, Geheimnissen und Datenzugriff ihre Signatur
und dieselbe Zulassung.

`core-x-managed/v1` erlaubt nur eine ausdrücklich neue Installation unter
`/opt/bonni-managed-core-x`, Projekt `bonni-core-x-managed`. PostgreSQL16 und18
haben feste getrennte Vorlagen (`compose.yaml`, `compose.pg18.yaml`). PG18 nutzt
`/var/lib/postgresql`; Client, Server und ausgewähltes Profil müssen dieselbe
Hauptversion haben. Bestehende PG16-Volumes werden nicht mit PG18 gestartet.
Der alte fünfteilige Core-x und Core43 mit eigenen Bind-Mounts werden nicht
übernommen. Ihre Umstellung benötigt einen eigenen geprüften Migrationsplan.

Core behält UID1000, schreibgeschütztes Root-Dateisystem, keine Capabilities und
den bestehenden AppArmor-/Seccomp-Vertrag. Nur der Root-Runner erhält den lokalen
Docker-Socket. Feste Initialisierungs-/Restore-Helfer besitzen nur die benötigten
Datei-Capabilities. HMAC-Schlüssel und private Journale liegen außerhalb der
Produktdaten. HTTP-Begleiter teilen nur Active/ Emergency-Netzwerk-Namensräume
und reichen8080 an127.0.0.1:3110 durch;3111 bleibt lokal. Emergency sieht Produkt-
dateien/Module schreibgeschützt, hat privaten temporären Laufzeitspeicher und
gesonderte Datenbank-Leser mit der bestehenden schmalen Authentifizierungsausnahme.
Candidate hat eigene Volumes, nur ein internes Datenbanknetz, keine veröffentlichten
Ports oder produktiven DB-Zugangsdaten und passive Slot-Marker. Der Master-Key
bleibt zur Entschlüsselung kopierter fachlicher Daten erhalten.

Nach Freigabe enthält das feste Host-Bundle Profil-Dateien, die unveränderte
`addon-isolation`-Hostprüfung, `release.env` mit Image-IDs und öffentliche Update-
Schlüssel. Die ausgewählte signierte Vorlage liegt dort als `compose.yaml`.
`bash install.sh fresh /privater/pfad/admin-password` prüft Images, PG-Version,
Layout und echten17-Punkte-Hostnachweis vor Geheimnissen oder Daten-Volumes.
Vorhandene Projekt-Ressourcen werden abgelehnt. Nach Bootstrap/optionalem signiertem
Add-on folgen Restore-Profil und Emergency-Provisionierung über die echte Root-Lease.
Transport bleibt bis zur Boot-Recovery und bestätigten Bereitschaft geschlossen.
`bash start.sh` führt diesen Wiederanlauf aus. Kein Systemdienst wird automatisch
installiert oder aktiviert.

## Isolierte Abnahme

`acceptance/launch.sh prepare /opt/bonni-managed-core-x-acceptance/acceptance/input.json`
baut gehashte eingefrorene Quellen mit unveränderlichen offiziellen Basis-Images.
Nur die private TESTCOPY erhält temporäre Herausgeber, eigene Projektpfade und
aktivierte Quellcodezulassung. Produktionsquellen/-schlüssel bleiben unverändert.
Ein gemeinsamer NPM-Build wird für kleine Versions-/Lizenz-Overlays wiederverwendet;
0.1.24/0.1.25 sind synthetische Teststände, keine Produktveröffentlichungen.

`acceptance/launch.sh run /opt/bonni-managed-core-x-acceptance/acceptance/plan.json`
prüft zuerst die Ablehnung des gesperrten Standes ohne Geheimnis-Mounts. Danach
laufen frische PG16-/PG18-Projekte seriell. Ein echter temporärer Administrator
meldet sich mit TOTP an; der HTTP-Treiber nutzt tatsächliche Serververwaltung-/Core-
Endpunkte. Er prüft Sicherung, signierte Queue, echten Runner/Docker-Wechsel,
passiven Candidate, veraltete Review-IDs und Software-Rücksetzung mit späteren
DB-/Dateiänderungen. Ein separat signierter fehlerhafter Teststand verändert
Testdaten und scheitert nach dem Umschalten; DB und Dateien müssen wiederhergestellt
werden. Ergebnisberichte enthalten keine Geheimnisse.

Nur Ressourcen mit passendem Projekt UND Nonce werden nach Erfolg entfernt;
Test-Zugangsdaten werden gelöscht. Gekennzeichnete Images/Build-Cache bleiben zur
gesonderten Entfernung; kein globales Pruning. Bei Fehlern bleiben private Beweise
und Testressourcen erhalten. Vor teuren Builds werden RAM, freier Speicher und ein
bereits aktives `bonni-core-addons-v1`-AppArmor-Profil geprüft. Es wird kein Hostprofil
geladen/ersetzt. Lokale Tests ersetzen den noch erforderlichen echten Docker-Lauf
nicht. Bis dahin bleibt die Zulassung gesperrt. Keine Produktivumstellung oder
Veröffentlichung wurde vorgenommen.

Die Core-Docker-Bauanweisung kopiert dieses präzise Verzeichnis vor der
Integritätsvorbereitung ins Image. Jede vorhandene Datei wird geschützt. Desktop-
Pakete dürfen das gesamte Verzeichnis weglassen; signierter vorhandener Inhalt
darf danach weder verändert, entfernt noch ergänzt werden.
