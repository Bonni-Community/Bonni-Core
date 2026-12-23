# Bonni Core v0.1.24

Dieser Veröffentlichungskandidat ergänzt die reguläre Installation von StüberlApp und Hub und übernimmt die Schnittstellen-Erweiterungen bis DEV64. Der veröffentlichte Core v0.1.23 und seine Signaturen bleiben als Herkunft erhalten. Vor einer Auslieferung sind der vollständige Bau, die Abnahme und die Freigabe mit den vorhandenen Schlüsseln erforderlich.

Die bestehenden Schnittstellen bleiben erhalten; frühere Referenzen und Verbraucher werden weiter geprüft. Der folgende Verlauf dokumentiert die übernommenen Entwicklungsstände.

# Bonni-Core-0.1.22-x-DEV64

Bei der Weiterentwicklung von Core, Apps und Add-ons bleiben bestehende Schnittstellenversionen erhalten. Neue Versionen können parallel hinzukommen. Die [Entwicklungsregeln](AGENTS.md) und die [Prüfungen zur Abwärtskompatibilität](docs/DEV64-SCHNITTSTELLEN.md) gelten auch für Folgeversionen. Dieser Entwicklungsstand ist unsigniert.

# Bonni-Core-0.1.22-x-DEV63

Bei einem Core-Update behalten kompatible Apps und Add-ons ihren bisherigen Stand. Maßgeblich sind ihre Anforderungen an die Schnittstellen der x-Linie und die benötigten Dienste. [Umfang und Prüfung](docs/DEV63-APP-KOMPATIBILITAET.md). Dieser Entwicklungsstand ist unsigniert.

# Bonni-Core-0.1.22-x-DEV62

Die StüberlApp x und das optionale Add-on Gourmet x lassen sich einzeln aktualisieren, solange ihre gemeinsamen Schnittstellen kompatibel bleiben. DEV62 ergänzt dafür die Installationsprüfung und die Einbindung der Gourmet-Datenbank. [Voraussetzungen und Prüffälle](docs/DEV62-GOURMET-X.md). Dieser Entwicklungsstand ist unsigniert.

# Bonni-Core-0.1.22-x-DEV61

Die persönliche Dokumentenablage erstellt aus einem Foto eine zweiseitige PDF. Auf die optimierte Ansicht folgt das vollständige Foto. [Bedienung, Grenzen und Prüfung](docs/DEV61-ZWEISEITIGE-FOTO-PDF.md). Dieser Entwicklungsstand ist unsigniert.

# Bonni-Core-0.1.22-x-DEV60

Fotos können in der persönlichen Dokumentenablage vor dem Hochladen als kompakte PDF gespeichert werden. [Bedienung, Grenzen und Prüfung](docs/DEV60-FOTO-PDF.md). Dieser Entwicklungsstand ist unsigniert.

# Bonni-Core-0.1.22-x-DEV59

Die persönliche Dokumentenablage unterstützt die Erkennung von Kassenbons, Rechnungen und Verträgen aus PDFs und Fotos. [Bonni Helfer, Bedienung und Prüfung](docs/DEV59-BONNI-HELFER.md). Die [Lizenzhinweise zur Texterkennung](apps/frontend/public/notices/NOTICE.txt) liegen der Oberfläche bei. Dieser Entwicklungsstand ist unsigniert.

# Bonni-Core-0.1.22-x-DEV58

Die persönliche Dokumentenablage unter **Arbeitsplatz** ordnet Kassenbons, Rechnungen und Verträge ein. Mitglieder können einzelne Originale für die Stüberl-Auslagenprüfung und die Kontor-Verwaltung freigeben. [Bedienung, Rechte und Prüfung](docs/DEV58-DOKUMENTENABLAGE.md). Dieser Entwicklungsstand ist unsigniert.

# Bonni-Core-0.1.22-x-DEV57

DEV57 verbindet ZIP-, RAR- und 7z-Archive in der Dokumentenablage mit dem optionalen, persönlich installierten 7-Zip-Programm im Docker-Add-on. [Umfang, Grenzen und Prüfung](docs/DEV57-OPTIONALES-7ZIP.md). Kein produktiver Einbau.

# Bonni-Core-0.1.22-x-DEV56

DEV56 merkt offene Uploadaufträge der Dokumentenablage auf diesem Gerät und stellt sie nach dem Neuladen wieder her. Beim Fortsetzen prüft Bonni bereits gespeicherte Dateien und vermeidet erneutes Speichern. [Umfang, Grenzen und Prüfung](docs/DEV56-UPLOADS-FORTSETZEN.md). Keine produktive Installation.

# Bonni-Core-0.1.22-x-DEV55

DEV55 macht die Dokumentenablage zu einer anfangs leeren eigenen Ablage mit Upload und Ziehen von Dateien. Neue Dateien werden automatisch nach Dateityp einsortiert; pro Ebene bleiben es höchstens sieben Ordner. [Umfang, Grenzen und Prüfung](docs/DEV55-DOKUMENTENABLAGE-UPLOAD.md). Keine produktive Installation.

# Bonni-Core-0.1.22-x-DEV53

DEV53 ergänzt persönliche OneDrive-, Google-Drive-, Dropbox- und Box-Laufwerke mit Anbieteranmeldung sowie freigegebene USB-Laufwerke am NAS/Server. App-Ordner verwenden den Gerätespeicher des Browsers; synchronisierte iCloud-Ordner lassen sich bei unterstützter Ordnerauswahl verbinden, sonst werden Dateien nach Bonni importiert. [Einrichtung, Prüfung und Grenzen](docs/DEV53-CLOUD-USB-GERAETE.md). Mobilgeräte bleibt ausgenommen. Cloud-App-Registrierungen und USB-Freigaben müssen noch eingerichtet und am tatsächlichen Ziel geprüft werden; keine produktive Installation.

# Bonni-Core-0.1.22-x-DEV52

DEV52 bindet allgemeine WebDAV-Server als persönliche Laufwerke an. Der eingetragene HTTPS-Endpunkt wird direkt verwendet; der vorhandene DAV-Transport aus Nextcloud wird wiederverwendet. [Bedienung, Prüfung und Grenzen](docs/DEV52-WEBDAV.md). Kein produktiver Einbau und kein Test gegen einen vorhandenen Kundenserver.

# Bonni-Core-0.1.22-x-DEV51

DEV51 verbindet die gemeinsame FTP-/FTPS-/SFTP-Karte mit tatsächlichen, persönlichen Serververbindungen und Laufwerken. [Bedienung, Prüfung und Protokollgrenzen](docs/DEV51-FTP-FTPS-SFTP.md). Verbindungstest und Speichern sind getrennt; SFTP prüft den Server-Fingerabdruck, FTPS Steuer- und Datenkanal-Zertifikate. Kein produktiver Einbau und kein Test gegen einen vorhandenen Kundenserver.

# Bonni-Core-0.1.22-x-DEV50

DEV50 fasst die Einrichtungsvorschauen für FTP, FTPS und SFTP unter einer gemeinsamen Karte „FTP / SFTP“ zusammen. Das Protokoll wird im Formular gewählt. [Umfang und Prüfung](docs/DEV50-FTP-SFTP.md).

# Bonni-Core-0.1.22-x-DEV49

DEV49 ergänzt persönliche Nextcloud-Verbindungen: automatische WebDAV-Adresse, manuelle Einrichtung, Verbindungstest und echtes Laufwerk mit Dateioperationen. [Umfang, lokale Prüfung und Grenzen](docs/DEV49-NEXTCLOUD.md). Kein produktiver Einbau und kein Test gegen eine vorhandene Nextcloud-Instanz. Die bestätigten Portal-Layouts sind weiterhin separat zu integrieren.

# Bonni-Core-0.1.22-x-DEV48

DEV48 ergänzt frei konfigurierbare persönliche SMB-/Samba-Verbindungen mit automatischer Verbindungswahl und manueller Fehlerkorrektur. Lokaler Bau-/Prüfstand für den späteren NAS-Test; keine BoCo-Änderung und keine produktive Zertifizierung. Umfang und Grenzen: [SMB für NAS](docs/DEV48-SMB-NAS.md). Die zuletzt besprochenen Portal-/Einstellungsbilder sind weiterhin Layoutentwürfe; diese SMB-Lieferung ersetzt ihre noch offene Oberflächenintegration nicht.

# Bonni-Core-0.1.22-x-DEV47

DEV47 setzt den gemeinsamen Desktop mit verschiebbaren, skalierbaren Fenstern, schmaler Startleiste, Einstellungen und Ordneroptionen um. Der Store nutzt den freigegebenen Docker-Katalog; Softwareaktualisierungen benötigen Docker DEV.8. Bau- und Prüfstand: [Desktop DEV47](docs/DEV47-DESKTOP.md).

# Bonni-Core-0.1.22-x-DEV46

DEV46 ergänzt persönliche Docker-Programme im gemeinsamen Dashboard und den regulär signierten Add-on-Installationsweg. Bau und lokale Prüfungen sind erfolgreich; die Produktionszertifizierung und BoCo-Einbindung stehen noch aus. Details: [DEV46-DOCKER-ADDON.md](docs/DEV46-DOCKER-ADDON.md).

DEV45 ergänzt das gemeinsame persönliche Dashboard für alle Apps: Computer, Meine Dokumente, persönliche Verknüpfungen, Dateiübertragung und Einreichung über vorhandene App-Funktionen. Umsetzung und Prüfgrenzen stehen in [Dashboard DEV45](docs/DEV45-DASHBOARD.md).

DEV44 prüft Core-Dateien offline gegen eine signierte Referenzliste. Ohne gültige Freigabe startet der Core nicht. Dieses Paket ist signierfertig und enthält keinen privaten Release-Schlüssel. Vorbereitung, Signieren und Grenzen stehen in [Offline-Integritätsschutz](docs/DEV44-OFFLINE-INTEGRITY.md).

# Bonni-Core-0.1.22-x-DEV43

DEV43 entfernt die allgemeine Mitgliederseite und die alten Helfer-App-Anzeigen. Apps öffnen ihre eigene Oberfläche. Der KI-Helfer wird als Hintergrund-Add-on bereitgestellt. Anleitung und Grenzen stehen in [Portal und Hintergrund-Helfer](docs/DEV43-PORTAL-UND-HELFER.md).

StüberlApp übernimmt den gemeinsamen Chat-/Info-Knopf auch im persönlichen Mitgliederbereich. [Änderung und Prüfung](docs/DEV42-KOMMUNIKATION.md).

# Bonni-Core-0.1.22-x-DEV41

[Bonni Helfer](docs/DEV41-BONNI-HELFER.md) unterstützt Capture mit lokalen Prüfhinweisen. Dieser bestehende Stand ist in DEV42 erhalten.

# Bonni-Core-0.1.22-x-DEV40

DEV40 unterstützt den vollständigen app-eigenen Mitgliederrahmen nach ausdrücklicher Deklaration im App-Menü. Details stehen in [Mitgliederlayout](docs/DEV40-MITGLIEDERLAYOUT.md).

# Bonni-Core-0.1.22-x-DEV39

[Gemeinsames Lager mit Hub](docs/DEV39-HUB.md) für StüberlApp und HocketApp einschließlich Veranstaltungen.

# Bonni-Core-0.1.22-x-DEV38

Der persönliche Abgleich startet in **Works → Fahrzeuge → Führerschein scannen**. [Einrichtung, Datenspeicherung und Test](docs/DEV38-FUEHRERSCHEIN.md).

Der Schriftzug „Control Center“ öffnet das Dashboard. Die Updateansicht meldet fehlende Versionsdateien und erklärt Installationssperren. [Bedienung, Fehleranalyse und Prüfumfang](docs/DEV37-DASHBOARD-UPDATES.md)

# Bonni-Core-0.1.22-x-DEV36

Die Benutzerverwaltung öffnet die Tabelle mit Live-Suche, kombinierten Filtern und der Statusleiste der Startseite. Zwei Konten lassen sich pro App vergleichen. [Bedienung und Prüfung](docs/DEV36-BENUTZER.md)

# Bonni-Core-0.1.22-x-DEV35

Die Länderdatei lässt sich unter Schutz laden, prüfen, aktualisieren und entfernen. [Ländervergleich einrichten](docs/DEV35-LAENDERVERGLEICH.md)

Der Anmeldeschutz bremst wiederholte Fehlversuche je Herkunft und Konto. [Bedienung und Grenzen](docs/DEV34-ANMELDESCHUTZ.md)

In DEV33 öffnete die Benutzerverwaltung am PC die geteilte Detailansicht mit Rollen pro App. [Bedienung und Prüfung](docs/DEV33-BENUTZER.md)

# Bonni-Core-0.1.22-x-DEV32

Die Benutzerliste unterscheidet Personen und technische Konten. [Bedienung und Prüfung](docs/DEV32-BENUTZER.md)

# Bonni-Core-0.1.22-x-DEV31

Die helle Diagnosekarte zeigt die neuesten Meldungen oben. Suche, App-Filter und Details öffnen sich bei Bedarf. [Bedienung und Prüfung](docs/DEV31-DIAGNOSE.md)

# Bonni-Core-0.1.22-x-DEV30

Die Systemübersicht startet mit gruppierten Fehlern und Warnungen. Über „Alle Meldungen“ ist der aktuelle Protokollausschnitt weiterhin abrufbar. [Diagnose und Prüfungen](docs/DEV30-DIAGNOSE.md)

# Bonni-Core-0.1.22-x-DEV29

Das Control Center zeigt die Systemauslastung neben dem filterbaren Live-Protokoll. Die Fußzeile unterscheidet aktives Backend, Datenbankrouting und erreichbare Reserve. [Bedienung, Konfiguration und Prüfungen](docs/DEV29-CONTROL-CENTER.md)

# Bonni-Core-0.1.22-x-DEV28

DEV28 korrigiert die in DEV27 dokumentierten Sicherheitsmeldungen in den Abhängigkeiten. Details und Prüfnachweise stehen unter [Sicherheitsupdates DEV28](docs/DEV28-ABHAENGIGKEITEN.md).

# Bonni-Core-0.1.22-x-DEV27

DEV27 erweitert die strikte Prüfung auf alle aktiven TypeScript-Quellen im Backend und Frontend. Mit `npm run types:audit` lassen sich verbliebene `any`-Typen, JavaScript-Dateien und die Compilerabdeckung erfassen. Eine erfolgreiche Typprüfung setzt keine Konvertierung des JavaScript-Bestands voraus. Siehe [Typprüfung DEV27](docs/DEV27-TYPPRUEFUNG.md).

# Bonni-Core-0.1.22-x-DEV26

DEV26 übernimmt den vollständigen gelieferten DEV25-Stand mit dauerhafter Journalspiegelung. Für StüberlApp-x DEV3 ergänzt er die eingeschränkte UUID-Schemaprüfung, native Nest-Routenmetadaten aktivierter Module und die Trennung exakt benannter lokaler App-Migrationsnachweise von Geschäftsdatenjournalen. Vorhandene Geschäftsdaten und offene Übertragungspakete werden nicht gelöscht. Die bisherigen Abschnitte und Berichte dokumentieren die Herkunft; der aktuelle Zusatzbericht ist docs/DEV26-STUEBERL-INTEGRATION-20261211.md.

# Bonni-Core-0.1.22-x-DEV25

Stand: 11.12.2026. Zweig x enthält jetzt den portierten Core mit NestJS und Fastify. Die bisherige TypeScript-/Express-Variante bleibt auf main erhalten.

DEV25 behebt die fehlende Übertragung von Transaktionen zur redundanten Datenbank. Ein dauerhaftes Journal überträgt vollständige Änderungen mit identischen IDs und Werten, holt Ausfälle nach und verhindert doppelte Anwendung nach verlorenen Bestätigungen. Bestehende Daten werden bei der Vorbereitung nicht zurückgesetzt. Nachweise und Grenzen stehen in [docs/NACHPRUEFUNG-DEV25.md](docs/NACHPRUEFUNG-DEV25.md). Die Rechte- und Anbindungskorrekturen aus DEV24 bleiben enthalten.

Die vollständige Backend-Quelle ist im aktiven Backend vorhanden: 451 Quelldateien und Ressourcen, darunter 431 TypeScript-Dateien. Der HTTP-Transport wurde von Express gelöst. Im geprüften Plattformstart registriert Nest 346 konkrete Methoden-/Pfadkombinationen in 20 Domänencontrollern und 21 Nest-Modulen. Dynamisch geladene Module und reguläre Ausdrücke für Frontend-Einstiege verwenden den abschließenden Nest-Dispatcher.

| Bereich | Aktiver Pfad |
| --- | --- |
| Programmeinstieg und App-Fabrik | apps/api/src |
| Core-Fachlogik, Anmeldung, Rechte, Prisma, System und Modulverwaltung | apps/backend/src |
| Bestehende React-Oberfläche | apps/frontend |
| Nest-/Fastify-Transport und portable HTTP-Verträge | packages/http |
| Gemeinsame TypeScript-Verträge und Version | packages/contracts |
| Herkunftsreferenz | migration/typescript |
| Nachweise und Portierungszuordnung | docs/verification |

Die Controller und Services behalten ihre fachlichen Funktionen. Typisierte Request-/Response-Adapter verbinden sie mit Fastify; die Routengruppen werden als native Nest-Controller und -Module registriert. Es läuft kein Express-Server und keine Express-Anwendung hinter einem Proxy. Die ursprüngliche Quelle unter migration/typescript wird nicht gestartet oder importiert.

## Start

Node.js 24 und npm 11 verwenden. Im entpackten Projektordner:

```bash
npm ci
npm run build
cp .env.example .env
```

In .env MASTER_KEY, DATABASE_URL und BONNI_BOOTSTRAP_ADMIN_PASSWORD für eine eigene x-Installation konfigurieren. Anschließend:

```bash
npm run database:bootstrap
npm start
```

Die Oberfläche und Plattform-API laufen standardmäßig unter http://127.0.0.1:3110. Der lokale Systemzugang verwendet Port 3111. BONNI_X_PORT und LOCAL_AUTH_PORT können getrennt gesetzt werden. Der Programmeinstieg lädt die .env im Projektstamm; BONNI_ENV_FILE erlaubt eine ausdrücklich gewählte andere Datei.

Der Datenbank-Bootstrap erstellt die bisherigen isolierten Datenbereiche und Rollen. Anmeldung, Benutzer, Kontakte, Personen, Rechte, Module, Diagnose, Konfiguration, Backups, Update-Verwaltung und die vorhandenen Anbindungen sind in der aktiven Laufzeit enthalten. Der Bereitschaftsstatus unter /api/health/ready prüft die tatsächliche Datenbank beziehungsweise den bestehenden Notlaufzustand.

SYSTEM ist ein Pfadalias auf apps für vorhandene Betriebshelfer. Gepflegt werden die aktiven Workspaces. Die historischen BoCo-Docker-Builddateien in der Herkunftsreferenz sind kein neuer Container-Build dieses Entwicklungsstands.

## Prüfung

Für bestehende x-Datenbanken vor dem ersten Start von DEV25 einmal `npm run database:mirror-prepare` mit den bisherigen Wartungsrechten ausführen. Der Befehl ergänzt technische Journal-Schemas und Trigger; er führt keinen Schema-Reset und keine Wiederherstellung über bestehende Datensätze aus. Die Verbindung und fachlichen Datenbanken bleiben erhalten. Einzelheiten zu Wartungsvariablen und konflikthaften Altständen stehen im aktuellen Prüfbericht. Bei einer frischen Installation richtet der vorhandene Bootstrap die Journale mit ein.

```bash
npm run check
```

Ergebnis dieses Stands: Build und Typprüfung erfolgreich; 69 Backendtests, 22 Frontendtests und 12 Transport-/Konfigurationstests bestanden, keine ausgelassen. Hinzu kommt der erfolgreiche Gesamtdurchlauf mit temporärer PostgreSQL-Datenbank, echter Anmeldung, Personenerstellung, Systembereichen, Chromium-Anmeldung, Abmeldung, lokalem System, schreibgeschütztem Notlauf sowie Start und kontrolliertem Ende des tatsächlichen Programmeinstiegs.

Die Integrationsprüfung verwendet ausschließlich ihre temporäre Datenbank und eigene Konfiguration. PostgreSQL- und Chromium-Testwerkzeuge sind Entwicklungsabhängigkeiten. Die dokumentierten Läufe wurden auf Linux x64 ausgeführt. Details und Grenzen der Prüfung stehen im Prüfbericht.

## Getrennte App-Linien

| Core | StüberlApp |
| --- | --- |
| Bisheriger Bonni Core | Reguläre TS-StüberlApp und deren DEV-Stände |
| Bonni-Core-x | Eigene StüberlApp-x |

Die reguläre TS-StüberlApp ist kein Kompatibilitätsziel für Core-x. Die eigene StüberlApp-x deklariert metadata.coreLine = "x". Installation und Laufzeitprüfung verweigern reguläre StüberlApp-Pakete ohne diese Deklaration. StüberlApp-x selbst ist kein Bestandteil dieses Pakets.

Neue fachliche Core-Funktionen und Korrekturen werden weiterhin in beiden Linien gepflegt. Die DEV-Zählung läuft pro Produkt unabhängig. Für x folgt auf diesen Stand entsprechend DEV25. AGENTS.md und BRANCHES.md enthalten die gemeinsame Regel; npm run sync:check prüft den dokumentierten lokalen main-Commit.

## Bisherigen Zweig getrennt öffnen

```bash
git worktree add ../Bonni-Core-TS main
```

Das Paket enthält beide lokalen Git-Zweige; x ist ausgecheckt. Es wurde kein GitHub-Zweig veröffentlicht und keine bestehende Installation umgestellt.
