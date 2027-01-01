# Bonni Core 0.1.24 – aktuelle Release-Vorbereitung

Stand: 01.01.2027. Bonni Core 0.1.24 ist noch nicht als fertiges Installationspaket veröffentlicht. Der am 31.12. lokal signierte vorbereitete Stand scheiterte anschließend im tatsächlichen Docker-Prüflauf; die Docker-Korrektur benötigt eine neue Vorbereitung und dazu passende Signatur.

Die Quelle verbindet den durch Originalinventar geprüften verwalteten Core vom26.12. mit dem vollständigen originalen nativen Einkaufs-/Fachmodul-Delta vom29.12. Die genauen Archiv- und Dateiwerte stehen in release/CORE-RECOVERY-PROVENANCE-20261230.json. Die unveränderten Native-Port- und HTTP-Quelldateien entsprechen der neuen StüberlApp. Ältere Prüfberichte bleiben historische Nachweise und sind keine Abnahme dieses Kandidaten.

Aktuelle Änderungen:

- Alle sechs Workspaces einschließlich SDK und ihre internen Abhängigkeiten tragen0.1.24; die API-Version stammt aus dem gleichen Vertrag.
- Das Manifest und der tatsächliche scoped Datenbankport akzeptieren höchstens512 deklarierte Delegates. Andere Manifestlisten behalten ihr256erLimit. Die tatsächlichen267Appdelegates,512/513, doppelte/ungültige Namen und gesperrte Fremd-/Raw-SQL-Zugriffe werden geprüft.
- Der portable Hub-Client wird ausschließlich als Hub-Add-on mit genau seinen sechs Modellen registriert. Paketidentität, Hashwerte, First-Party-Ausführungsnachweise und JsonNull-Namensräume bleiben erforderlich. Die öffentliche Ressort-/Gourmet-Clientregistrierung bleibt erhalten.
- Native Modul- und Transportgrenzen, die owning App-Schemamigration, Cachebindung an Ausführungsimages, Emergency-Schreibschutz und echte ABI4-Isolationsprüfungen bleiben erhalten.
- Dependency-Lifecycles werden bei Installation übersprungen; Scarf-Analytics, DoNotTrack und Prisma-Update-/Checkpointtelemetrie sind deaktiviert. Nur die ausdrücklich versionierten eigenen Build-/Prisma-Schritte laufen.

Der Quell-/PR-Bau führt vollständige aktuelle Tests aus und exportiert nur einen ausdrücklich unsignierten Prüfstand. Der reguläre Containerweg baut die endgültige Runtime, exportiert exakt diese zur lokalen Signierung mit dem vorhandenen Schlüssel, prüft die zurückgegebene öffentliche Signatur und verlangt anschließend tatsächliche signierte Container-, Add-on-Isolations- und Offlineabnahme. Bestehende0.1.23-Dateien werden dabei nicht geändert. Private Signierschlüssel gehören nicht zu GitHub.

Historische Git-Abstammungs-/main-Abgleichsgates bleiben unverändert. Die derzeit fehlenden ursprünglichen main-Objekte werden nicht erfunden und eine neuere Quellprüfung behauptet keinen abgeschlossenen historischen Abgleich.

Noch offen: frischer vollständiger0.1.24Bau, aktuelle Typ-/Fach-/Verbraucher-/Integrationsprüfungen, reale gemeinsame Abnahme mit der aktuellen StüberlApp, autorisierte Signierung und Containerabnahme. Die Übernahme vorhandener Vereinsdaten benötigt ihre eigene bestandserhaltende Migration und Rücksetzungsprüfung. Ein frischer Installer ersetzt diese nicht. Verein und Test wurden durch diese Vorbereitung nicht verändert.


## Docker-Korrektur vom 01.01.2027

Der Abschlusslauf `53013091169` auf dem Windows-Freigabecommit `a4d55d4f6fd7195bf964e1622d933fb7a5b4ff15` hat die öffentliche Signatur geprüft und das signierte Image gebaut. Anschließend scheiterte die tatsächliche Docker-Isolationsprüfung, weil Compose das vollständig eingebettete seccomp-JSON als Host-Dateinamen behandelte (`file name too long`). Der ursprüngliche Vorbereitungslauf war `52948814114`, Versuch 1, mit Quelle `ae426f397eb634808a0e18f466b031451a886001`.

Die Korrektur übergibt den bereits vorhandenen, inhaltlich geprüften seccomp-Hostpfad. Beide generierten ABI-Overlays verwenden die mitgelieferte Datei `./addon-isolation/seccomp-amd64.json`. Probeplan und Compose-Prüfung bekommen deren expliziten normalisierten absoluten Pfad. Der bisherige Aufruf ohne Zusatzoption behält seine Inline-Darstellung. Die Option wird ausschließlich bei `plan` und `compose` akzeptiert. Die Hostdatei wird vor dem Erstellen weiterhin mit der signaturgeschützten Policy im Image verglichen; anschließend muss Docker im erzeugten Container exakt denselben seccomp-Inhalt melden. AppArmor-Profile, seccomp-Regeln, Rechte-, Namespace-, Eigentums- und Bereinigungsprüfungen bleiben unverändert. Der Smoke-Test kopiert den unveränderten Policyordner in sein temporäres Compose-Projekt und prüft dort denselben Pfad.

Die bisherige öffentliche Freigabe gehört ausschließlich zum alten Vorbereitungslauf. Ihre beiden aktuellen Freigabedateien werden für die neue Vorbereitung entfernt; die Originaldateien bleiben in der Git-Historie erhalten. Da auch der geschützte Prüfer korrigiert wird, darf die alte Signatur nicht auf die neue Runtime übertragen werden. Der neue 0.1.24-Stand benötigt nach erfolgreicher Vorbereitung erneut die vorhandene lokale Windows-Signierung mit dem bereits eingerichteten Schlüssel. Es werden weder Schlüssel ersetzt noch Prüfungen umgangen. Eine fertige Veröffentlichung ist erst nach erfolgreichem realem Docker-Abschluss samt Installerprüfung belegt.

Die gezielten portablen Transport-, CLI-, Manipulations- und Bereinigungstests prüfen die Korrektur vor dem erneuten GitHub-Bau. Sie sind kein Nachweis einer hier ausgeführten Docker-/Kernelabnahme; diese erfolgt auf dem GitHub-Runner.


Der folgende reale Lauf `53072349461` auf `94d6cdace2c22b54368e9237cfc44498d99339d2` hat den Container einschließlich tatsächlicher Host-Isolationsprüfung sowie unsignierter und manipulierter Startablehnung erreicht. Anschließend scheiterte die Compose-Konfigurationsprüfung. Mit der tatsächlichen Runner-Version Compose 2.38.2 wurde der Fehler ohne Daemon reproduziert: Basisdatei und Overlay enthielten beide `no-new-privileges:true`; diese Version hängt die Einträge beim Zusammenführen an und weist das Duplikat zurück. Die Overlays ergänzen deshalb nur die drei weiteren Optionen. Der fertige zusammengeführte Vertrag verlangt weiterhin alle vier Optionen einschließlich `no-new-privileges:true`.

Alle drei mitgelieferten Hostabläufe binden den seccomp-Pfad unabhängig von geerbten Umgebungswerten an ihre tatsächlich enthaltene Policydatei. Dadurch bleibt die geschützte Prüfung auf den exakten absoluten Pfad bestehen. Nur die Konfigurationsprüfung aktiviert das Wartungsprofil, damit auch der ansonsten inaktive App-Installer mitgeprüft wird; sie startet diesen Dienst nicht. Die vollständige zusammengeführte Konfiguration wird mit Compose 2.38.2 und 5.8.1 für beide ABI-Overlays gegen den unveränderten geschützten Vertrag geprüft. Das ist eine echte Parser- und Vertragsprüfung ohne Docker-Daemon; der nächste GitHub-Lauf muss weiterhin den vollständigen realen Container-Smoke abschließen.
