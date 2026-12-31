# Persönliche FTP-/FTPS-/SFTP-Verbindungen · Core DEV51

19. Dezember 2026. Erweiterung des vorbereiteten Core-x-Standes DEV50. Kein Einbau auf BoCo oder NAS und keine Verbindung zu einem vorhandenen Kundenserver. Die lokalen Prüfungen verwenden ausschließlich Testserver und künstliche Konten.

## Bedienung

Unter Neue Verbindungen → FTP / SFTP wird das Protokoll gewählt. FTPS bleibt vorausgewählt. Servername/IP, Benutzername und Passwort werden frei eingetragen; es gibt keine feste NAS-Adresse. Die automatische Einrichtung verwendet die jeweiligen Anfangswerte: FTPS mit explizitem TLS bzw. FTP auf Port 21, SFTP auf Port 22. Für implizites FTPS ist Port 990 vorgesehen. Eigene ausdrücklich eingegebene Ports bleiben beim Modus- und Protokollwechsel erhalten. Automatisch bedeutet keine Gerätesuche und keinen Wechsel auf ein schwächeres Protokoll.

Nach einem fehlgeschlagenen Test öffnet sich die manuelle Einrichtung. Port, FTPS-Art, Startordner und Schreibschutz können angepasst werden; übrige Eingaben bleiben erhalten. Der Startordner ist ein absoluter POSIX-Pfad, beispielsweise `/Daten/Belege`; die Browsernavigation darunter verwendet relative Pfade.

Testen und Speichern sind getrennte Aktionen. Beim Speichern wird serverseitig erneut getestet. Erst nach erfolgreicher Antwort erscheint das persönliche Laufwerk im Arbeitsplatz und Ordnerbaum mit FTP-/FTPS-/SFTP-Kennzeichnung. Nach dem Speichern wird das Passwort aus dem Formular entfernt. Schließen und Kontowechsel brechen ausstehende Formularaktionen ab; Zugangsdaten werden nicht im Browser-Speicher abgelegt.

FTP überträgt Zugangsdaten und Daten unverschlüsselt und verlangt dafür eine ausdrückliche Bestätigung im Formular. FTPS prüft das Zertifikat und schützt Steuer- und Datenkanal mit TLS. Es gibt keinen automatischen Rückfall von FTPS auf FTP und keinen Schalter zum Abschalten der Zertifikatsprüfung. Eigene Zertifizierungsstellen müssen regulär in der Core-Laufzeit vertraut sein.

SFTP nutzt ausschließlich das SSH-Dateisubsystem, keine Shell oder Portweiterleitung. Beim ersten Kontakt ohne hinterlegten Schlüssel stoppt der Verbindungsversuch vor der Anmeldung. Der öffentliche SHA-256-Server-Fingerabdruck wird angezeigt. Er muss mit einer vertrauenswürdigen Angabe des Servers verglichen und ausdrücklich bestätigt werden; danach ist ein neuer Verbindungstest nötig. Ein bekannter abweichender Schlüssel wird abgewiesen. Eine Erstbestätigung ersetzt keine unabhängige Identitätsprüfung durch den Benutzer. Bei einem geänderten Ziel werden ausstehende Schlüsselbestätigungen verworfen.

## Dateioperationen und Protokollgrenzen

Vorhanden sind Ordnernavigation und Verlauf, Download, Upload, Ordner anlegen, Umbenennen sowie bestätigtes Löschen von Dateien und leeren Ordnern. Schreibschutz und Rechte des entfernten Kontos werden berücksichtigt. Verknüpfungen auf dem Server bleiben sichtbar, können hier aber nicht geöffnet oder verändert werden. Pfade mit Traversierungen, Steuerzeichen, Backslash oder FTP-Platzhalterzeichen werden abgewiesen. Dateiübertragungen sind auf 25 MiB pro Datei begrenzt; Listen, Laufzeit und Parallelität sind ebenfalls begrenzt.

Neue Ziele werden vor Upload und Umbenennen auf vorhandene Einträge geprüft. Uploads verwenden eigene temporäre Namen; nach Fehlern darf nur die eigene temporäre Datei aufgeräumt werden, niemals der gewünschte Zielname. SFTP verwendet exklusives Erstellen und das normale SFTP-v3-Umbenennen ohne die überschreibende POSIX-rename-Erweiterung.

FTP/FTPS bieten keine portable atomare „nur wenn noch nicht vorhanden“-Umbenennung. Zwischen einer Zielprüfung und RNTO kann ein anderer Client einen Eintrag anlegen. Die Vorprüfungen und temporären Uploads verkleinern dieses Zeitfenster, beseitigen es aber nicht. Die API kennzeichnet FTP/FTPS daher mit `atomicNoReplace:false`; eine garantierte Verhinderung parallelen Überschreibens wird nicht behauptet. Normale FTP-/FTPS-Serverrechte bleiben maßgeblich.

Der eingestellte Startordner ist ein Navigationsbereich. Beobachtete Verknüpfungen und abweichende Pfadauflösungen werden abgewiesen; entfernte Pfadprüfungen und spätere Dateibefehle sind jedoch nicht auf jedem Server atomar. Eine serverseitige gleichzeitige Verknüpfungsänderung oder ein bösartiger Server lässt sich dadurch nicht zuverlässig einsperren. Für einen festen Sicherheitsbereich sind ein geeignet eingeschränktes Remote-Konto und bei Bedarf dessen serverseitiger Jail/Chroot erforderlich. Bonni erstellt keinen Mount oder Betriebssystem-Sandbox auf dem entfernten Server.

Ordner werden ausschließlich mit dem nicht rekursiven RMD/RMDIR entfernt. Es gibt keine rekursive Löschfunktion oder angebundene Rücknahme im Bonni-Papierkorb. Kopieren/Ausschneiden/Einfügen und Übertragungen zwischen Bonni/SMB/Nextcloud/FTP/SFTP bleiben ein eigener nächster Schritt.

## Speicherung und Transport

Die getrennte API liegt unter `/api/system/explorer/workspace/transfer-connections`. Eigentümer ist ausschließlich das geprüfte persönliche Core-Konto. Die Verwaltung verwendet vorhandene CUID-Konto-IDs, UUID-Verbindungs-IDs und revisionsgebundene Änderungen. Änderungen an Server, Port, Protokoll, TLS-Art, Benutzer oder SFTP-Schlüssel erfordern die erneute Passworteingabe.

Pro Verbindung liegt ein SystemSetting-Datensatz unter `personal-transfer:<Konto>:<Verbindung>`. Die Zugangsdaten werden mit dem vorhandenen Private-Data-Port versiegelt, gebunden an Konto und Verbindungs-ID. Kein neuer Produktionsschlüssel, kein Ersatzschlüssel und kein neu entwickeltes Verschlüsselungsverfahren. Öffentliche Antworten enthalten keine Passwörter oder verschlüsselten Zugangsdaten. Die bestehende Kontolöschung entfernt nur die lokalen Verbindungsdaten innerhalb derselben Transaktion; entfernte Dateien bleiben davon unberührt.

Der Transport verwendet die etablierten Bibliotheken basic-ftp und ssh2. DNS-Antworten werden geprüft und die ausgewählte Adresse für die Operation festgehalten. Loopback, Link-Local-/Metadaten-, Multicast- und nicht spezifizierte Ziele sind gesperrt; öffentliche und private LAN-/ULA-Ziele sind vorgesehen. Testausnahmen für lokale Server existieren ausschließlich als Konstruktorinjektion in den Prüffällen. Es gibt keinen Browserparameter zum Umgehen der Ziel- oder Zertifikatsprüfung.

FTP verwendet nur passive Datenverbindungen zum geprüften Steuerkanal-Gegenüber. Ein anderer vom Server genannter Transferhost wird abgewiesen. Auch noch nicht verbundene Daten-Sockets müssen beim Operationsende geschlossen werden. API-Client und Runtime-Proxy wiederholen Anmeldungen oder Schreibaktionen nicht an einen Ausweichserver. Fehlerantworten enthalten keine Rohmeldungen mit Zugangsdaten.

## Prüfung und Abnahme

Vollständiger Bau, abschließender Backend-/Frontend-Bau und Workspace-Typprüfung bestehen. 255 Core-Unit-Tests und 214 Frontend-Tests bestehen ohne Fehler oder übersprungene Fälle. Darunter sind zehn tatsächliche lokale FTP-/FTPS- und elf lokale SSH-/SFTP-Wire-Tests sowie acht Prüfungen der gemeinsamen Pfad-/DNS-/Protokollgrenzen. Die temporäre PostgreSQL-/HTTP-Integration besteht einschließlich Transfer-Kontotrennung, verschlüsselter Speicherung, konkurrierender Revisionen und transaktionaler Löschung. Sieben Chromium-Prüfgruppen bestehen ohne Seitenfehler oder unbeabsichtigte Requests; es wurden keine Screenshots erzeugt.

Aktuelle Prüfprotokolle stehen unter `docs/verification/transfer-dev51`. Lokale FTP-, explizite/implizite FTPS- und SSH/SFTP-Testserver prüfen den tatsächlichen Transport. Kurzlebige Schlüssel/Zertifikate entstehen außerhalb der Produktquellen und werden entfernt. Diese Tests sind keine Live-Abnahme eines vorhandenen NAS oder FTP-/SFTP-Servers.

Für die Abnahme am eigenen Server zuerst mit einem beschränkten Testkonto einen Testordner lesen. Bei erlaubten Schreibrechten eine kleine entbehrliche Datei hochladen, herunterladen, umbenennen und nach Bestätigung löschen; einen selbst angelegten leeren Ordner ebenfalls prüfen. Keine vorhandenen Nutzdaten für Löschtests verwenden. SFTP-Fingerabdruck, falsches Passwort, FTPS-Zertifikat, Schreibschutz, erneute Anmeldung und ein zweites Bonni-Konto müssen getrennt geprüft werden.

Der reguläre Core-x-Bau-/Zertifizierungsweg und der vorhandene Private-Data-Schlüssel sind vor einem Einbau abzugleichen. Ein produktives Container-Image wurde nicht gebaut. Die bekannten übernommenen Legacy-Pfade des Containerbaus sowie die offene vollständige Portal-Integration werden durch diese Verbindungserweiterung nicht erledigt. Diese Arbeitskopie enthält keinen Git-Verlauf oder bearbeitbaren main-Zweig; der main-Prüfstand wird nicht vorgerückt und die eingefrorene Herkunft bleibt unverändert.

Offizielle Grundlagen: [basic-ftp](https://github.com/patrickjuchli/basic-ftp) und [ssh2](https://github.com/mscdex/ssh2). Protokolle und kryptografische Verfahren werden durch diese bestehenden Bibliotheken implementiert.
