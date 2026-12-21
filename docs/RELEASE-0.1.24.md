# Bonni Core v0.1.24 · Veröffentlichungskandidat

Dieser Kandidat übernimmt die kompatiblen Weiterentwicklungen bis Core x DEV64 auf Basis des veröffentlichten Core v0.1.23. Er bereitet die reguläre Wartungsinstallation von StüberlApp und deren Pflicht-Add-on Hub neben dem vorhandenen Kontor-Vertrag vor. StüberlApp und Hub bleiben getrennte Produkte mit eigenen Freigaben.

## Herkunft

- Veröffentlichter Ausgangsstand: Core v0.1.23, Quellcommit `4cc39f2a3955ab16102eb6084cc8f9e54fe0aa8e`, Quellbaum `19886e01a38c1654ef382935847af5fd4a4bb43a`.
- Funktionsquelle: `Bonni-Core-0.1.22-x-DEV64.zip`, SHA-256 `3d9818b6848aae711980be67d3754074aac885385b2100ac56b3298dc091e3eb`.
- Gemeinsame Entwicklungsbasis für die Übernahme: DEV57, Archiv-SHA-256 `cd67988e0e29bad873c6cdab281b402166500223acbeead779b88fe9ddbcfd5f`.
- Die vorhandene TypeScript-Herkunftsreferenz und ihr Baseline-Prüfstand bleiben erhalten. Ein neuer vollständiger main/x-Abgleich oder eine neue historische Git-Prüfung wird nicht behauptet.

Die veröffentlichten v0.1.23-Dateien und dessen Tag werden nicht überschrieben. Paketversionen, API-Version, Imagebezeichnung, Installationsarchiv und aktuelle Bauwerkzeuge dieses Kandidaten verwenden v0.1.24.

## Beabsichtigtes Verhalten

Die festen Wartungsverträge von Kontor, Stüberl und Hub erhalten administrative Datenbankrechte ausschließlich im kurzlebigen, ausdrücklich gestarteten Wartungsdienst. Hub ist auf genau sechs Modelle in seiner eigenen Datendomäne beschränkt und verwendet den bestehenden portablen Datenbankpaketvertrag. Der normale Core erhält keine allgemeinen DDL-Rechte. Die normale Paketprüfung prüft beide vorhandenen Signaturen, das vollständige Inventar, Versionsfolge, Modulvertrag und Abhängigkeiten vor dem Austausch. Ein fehlender kompatibler Hub verhindert die Stüberl-Installation. Der öffentliche Hub-Vertrauenseintrag wird erst nach Bestätigung der vorhandenen Signieridentität regulär in einen signierten Core aufgenommen; die lokale Implementierung legt keinen Ersatzschlüssel an.

Bisherige veröffentlichte Schnittstellen und Referenzen bleiben bestehen. Die DEV64-Prüfungen für alte Verbraucher, parallele Dienstversionen und unabhängige Modulupdates werden zusätzlich in der vollständigen CI-Vorprüfung ausgeführt. Eine neue Produktversion ersetzt keinen tatsächlichen Vertragsnachweis.

## Freigabestand

Dieses Dokument beschreibt einen unsignierten Kandidaten. Lokaler Bau, Typprüfung, Unit-/Frontend-/Mirror-Tests, unveränderte Schnittstellenreferenzen, Modulkompatibilität und die vollständige HTTP-/PostgreSQL-Integration wurden erfolgreich geprüft. Die echte Stüberl-Datenbank mit 249 Modellen und 105 Enums wurde zusätzlich auf primärer und redundanter Datenbank isoliert eingerichtet; Laufzeitrechte, Mirror und Wiederholung wurden geprüft. Der lokale Nachweis steht in [core-0.1.24-local-validation.json](verification/core-0.1.24-local-validation.json).

GitHub-CI, die bestehende externe Release-Signatur und der Containerstart mit PostgreSQL, Anmeldung, Speicherung und Neustart stehen noch aus. Die tatsächliche gemeinsame Offline-ZIP-Installation der getrennt signierten Stüberl-/Hub-Pakete und der Stüberl-Laufzeitnachweis bleiben eine zusätzliche Abnahme im privaten App-Projekt. Die isolierte Datenbankprüfung ersetzt diese Abnahme nicht.

Der Root-Prüfschlüssel bleibt unverändert. Es werden keine Ersatzidentitäten erzeugt. Die konkrete endgültige Runtime wird erst nach dem Bau freigegeben; nachträgliche Quelländerungen erfordern einen neuen Bau. Details zum Ablauf stehen in [GITHUB-ACTIONS-0.1.24.md](GITHUB-ACTIONS-0.1.24.md) und [CORE-X-INSTALLABLE-GITHUB.md](CORE-X-INSTALLABLE-GITHUB.md).
