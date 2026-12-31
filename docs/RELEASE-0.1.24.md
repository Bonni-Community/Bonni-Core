# Bonni Core 0.1.24 – aktuelle Release-Vorbereitung

Stand: 30.12.2026. Dieser Kandidat ist noch nicht produktiv signiert oder veröffentlicht.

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
