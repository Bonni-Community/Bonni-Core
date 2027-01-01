# Persönliche WebDAV-Verbindungen · Core DEV52

19. Dezember 2026. Erweiterung des vorbereiteten Core-x-Standes DEV51. Kein produktiver Einbau und kein Test gegen einen vorhandenen Kundenserver. Die Prüfungen verwenden lokale HTTPS-Testserver bzw. künstliche entfernte Transporte.

## Bedienung

Unter Neue Verbindungen → WebDAV werden Name, vollständige HTTPS-Adresse der gewünschten WebDAV-Sammlung, Benutzername und Passwort bzw. App-Passwort angegeben. Beispiel: `https://dav.beispiel.de/dateien/`. Der eingetragene Pfad ist der Einstieg; es wird kein Nextcloud- oder Benutzerpfad ergänzt. Es gibt keine feste NAS-Adresse und keine Gerätesuche.

Nach einem fehlgeschlagenen automatischen Test wird die manuelle Einrichtung angezeigt. Die WebDAV-Adresse kann dort angepasst werden; sie muss zum selben HTTPS-Ursprung wie die Serveradresse gehören. Eine ausdrücklich eingetragene Adresse bleibt beim Moduswechsel erhalten. Ein optionaler relativer Unterordner, beispielsweise `Belege/2026`, begrenzt den sichtbaren Einstieg. Schreibschutz verhindert Änderungen über diese Verbindung.

Testen und Speichern sind getrennte Aktionen. Beim Speichern wird serverseitig erneut getestet. Erst nach erfolgreicher Antwort erscheint das persönliche Laufwerk im Arbeitsplatz und Ordnerbaum mit dem WebDAV-Symbol. Das Passwort wird nach dem Speichern aus dem Formular entfernt. Schließen und Kontowechsel brechen ausstehende Aktionen ab; Zugangsdaten werden nicht im Browser-Speicher abgelegt.

## Dateioperationen und Grenzen

Unterstützt werden Ordnernavigation und Verlauf, Download, Upload, Ordner anlegen, Umbenennen sowie bestätigtes Löschen einzelner Dateien. Dateien werden tatsächlich über WebDAV übertragen. Es gibt keine automatische Vollkopie des entfernten Laufwerks oder Hintergrund-Synchronisation.

- Höchstens 25 MiB pro Datei; Ordnerlisten, Antworten, Laufzeit und Parallelität sind ebenfalls begrenzt.
- Neue Uploads und Umbenennungen überschreiben keine vorhandenen Ziele. Bedingte HTTP-/WebDAV-Anfragen prüfen die aktuelle entfernte Versionskennung. Der Server muss für Download und versionsgebundene Dateiänderungen eine passende starke ETag-Kennung liefern; andernfalls wird die Aktion als nicht sicher durchführbar gemeldet.
- Das Löschen von Ordnern bleibt deaktiviert. WebDAV-DELETE auf einer Sammlung wirkt rekursiv; eine vorherige Leerprüfung würde gleichzeitige Änderungen nicht zuverlässig ausschließen.
- Eine Dateilöschung findet auf dem entfernten Server statt. Ob dessen eigener Papierkorb greift, hängt von diesem Server ab; Bonni bietet dafür keine Rücknahme.
- Mehrdeutige kodierte Punkt-/Trennzeichen- und Steuerzeichenfolgen in Dateinamen werden vor einem Zugriff abgewiesen. Andere erlaubte Satzzeichen und gewöhnliche Prozentzeichen bleiben erhalten.
- Anmeldung in diesem Stand mit HTTP Basic über geprüftes HTTPS. Keine Digest-, NTLM-, OAuth-, Clientzertifikats- oder anonyme Anmeldung; kein unsicheres HTTP und kein Formularschalter zum Abschalten der Zertifikatsprüfung. Eigene Zertifizierungsstellen müssen regulär in der Core-Laufzeit vertraut sein.
- Kopieren/Ausschneiden/Einfügen und Übertragungen zwischen Bonni/SMB/Nextcloud/FTP/SFTP/WebDAV sind ein eigener nächster Schritt. Weitere nicht angebundene Anbieter bleiben Einrichtungsvorschauen.

Die drei Registerkarten Meine Verbindungen · Bonni-Freigaben · Neue Verbindungen, Mobilgeräte und das obere X bleiben erhalten. Die vollständige neue Freigabe-Einladung und das Bearbeiten/Trennen gespeicherter Verbindungen benötigen weiterhin ihre vollständige Oberfläche. Die persönliche WebDAV-API bietet revisionsgebundenes Ändern, erneutes Testen und Trennen bereits an.

## Wiederverwendung und Speicherung

Der generische WebDAV-Adapter verwendet den bereits geprüften öffentlichen DAV-/HTTPS-Transport aus der Nextcloud-Anbindung. Netzwerk-, XML- und Dateioperationscode werden dafür nicht dupliziert. Der Adapter setzt die ausdrücklich eingegebene Sammlung als Endpunkt und übersetzt Fehler in eigene WebDAV-Meldungen. Die Nextcloud-Einrichtungslogik und bestehende Verbindungen bleiben erhalten.

Die getrennte API liegt unter `/api/system/explorer/workspace/webdav-connections`. Eigentümer ist ausschließlich das geprüfte persönliche Core-Konto. Die Verwaltung verwendet die vorhandenen CUID-Konto-IDs, UUID-Verbindungs-IDs und revisionsgebundene Änderungen. Änderungen an Server-/WebDAV-Adresse oder Benutzer erfordern die erneute Passworteingabe.

Pro Verbindung liegt ein SystemSetting-Datensatz unter `personal-webdav:<Konto>:<Verbindung>`. Die Zugangsdaten sind ausschließlich über den vorhandenen Private-Data-Port versiegelt, gebunden an Konto und Verbindungs-ID. Kein neuer Produktionsschlüssel, kein Ersatzschlüssel und kein neu entwickeltes Verschlüsselungsverfahren. Öffentliche Antworten enthalten keine Passwörter oder verschlüsselten Zugangsdaten. Anlegen, Ändern und Trennen laufen in serialisierbaren lokalen Datenbanktransaktionen ohne verzögertes Notlauf-Wiederholen; bei einem Serialisierungskonflikt wird nur die lokale Transaktion begrenzt erneut geprüft, kein entfernter Verbindungstest wiederholt. Zählung und Einfügen sind für höchstens 100 persönliche WebDAV-Verbindungen atomar zusammengefasst. Ein vorhandener alter Überhang blockiert nicht das Anzeigen der bestehenden Verbindungen. Die bestehende Kontolöschung entfernt nur die lokalen Verbindungsdaten in derselben Transaktion; entfernte Dateien bleiben davon unberührt.

Der HTTPS-Transport prüft Zertifikate, DNS-Antworten und das Ziel. Die ausgewählte Adresse wird für die Operation festgehalten. Weiterleitungen werden abgelehnt, statt Zugangsdaten an ein weiteres Ziel weiterzugeben. Loopback, Link-Local-/Metadaten-, Multicast- und nicht spezifizierte Ziele sind gesperrt; öffentliche und private LAN-/ULA-Ziele sind vorgesehen. Lokale Testausnahmen existieren ausschließlich als Konstruktorinjektion in den Prüffällen. Es gibt keinen Browserparameter zum Umgehen der Ziel- oder Zertifikatsprüfung.

WebDAV-XML wird mit dem vorhandenen etablierten Parser gelesen. DTDs, ungültige DAV-Strukturen und Pfade außerhalb des eingestellten Einstiegs werden abgewiesen. API-Client und Runtime-Proxy wiederholen Anmeldungen oder Schreibaktionen nicht an einen Ausweichserver. Fehlerantworten enthalten keine Rohmeldungen mit Zugangsdaten.

## Prüfung und Abnahme

Vollständiger Bau, abschließender Backend-/Frontend-Bau und Workspace-Typprüfung bestehen. 295 Core-Unit-Tests und 242 Frontend-Tests bestehen ohne Fehler oder übersprungene Fälle. Darunter sind sechs tatsächliche lokale HTTPS-/WebDAV-Wire-Tests und 34 fokussierte Backend-Prüfungen. Die temporäre PostgreSQL-/HTTP-Integration besteht einschließlich verschlüsselter Speicherung, Kontotrennung, CAS-Revisionen, atomarer Aufnahme von zwei gleichzeitigen Anfragen bei 99 bestehenden Verbindungen und transaktionaler Löschung. Acht Chromium-Prüfgruppen bestehen ohne Seitenfehler oder unbeabsichtigte Requests; es wurden keine Screenshots erzeugt.

Aktuelle Prüfprotokolle stehen unter `docs/verification/webdav-dev52`. Lokale HTTPS-/WebDAV-Testserver prüfen den tatsächlichen Transport. Kurzlebige Testzertifikate entstehen außerhalb der Produktquellen und werden entfernt. Diese Tests sind keine Live-Abnahme eines vorhandenen NAS oder WebDAV-Servers.

Zur Abnahme am eigenen Server zunächst mit einem beschränkten Testkonto einen Testordner lesen. Bei erlaubten Schreibrechten eine kleine entbehrliche Datei hochladen, herunterladen, umbenennen und nach Bestätigung löschen. Schreibschutz, erneute Anmeldung, falsche Zugangsdaten, Zertifikatsfehler und ein zweites Bonni-Konto getrennt prüfen. Keine vorhandenen Nutzdaten für Löschtests verwenden.

Produktionszertifizierung und Installation stehen noch aus. Es wurde kein Container-Image gebaut; der reguläre Core-x-Bau-/NAS-Weg ist mit den übernommenen Legacy-Pfaden separat abzugleichen. Die vollständige bestätigte Portal-Integration wird durch diese Verbindungserweiterung nicht erledigt. Diese Arbeitskopie enthält keinen Git-Verlauf oder bearbeitbaren main-Zweig; Git-basierte Baseline-, Portierungs- und main-Abgleichsprüfungen werden nicht als bestanden behauptet. Der dokumentierte main-Prüfstand bleibt unverändert und die eingefrorene Herkunft bleibt erhalten.

Offizielle Grundlagen: [WebDAV, RFC 4918](https://www.rfc-editor.org/rfc/rfc4918.html) und [HTTP Basic, RFC 7617](https://www.rfc-editor.org/rfc/rfc7617.html). Die implementierte Teilmenge und ihre Grenzen sind oben ausdrücklich beschrieben.

Die Korrektur der Verbindungsgrenze und der ausschließlich transaktionalen Zugangsdaten-Schreibwege gilt in DEV52 für WebDAV. SMB, Nextcloud und FTP/SFTP behalten hier ihre übernommenen Aufnahme-/Schreibmuster; deren entsprechende Grenzfälle sind als bestehende Einschränkung separat zu bearbeiten. Die funktionalen Regressionen dieser Anbieter wurden ausgeführt, eine Übertragung dieser speziellen Korrektur wird nicht behauptet.
