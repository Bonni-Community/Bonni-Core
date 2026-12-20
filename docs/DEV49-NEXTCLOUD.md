# Persönliche Nextcloud-Verbindungen · Core DEV49

19. Dezember 2026. Erweiterung des lokal vorbereiteten Core-x-Standes DEV48. Kein Einbau auf BoCo oder NAS, kein produktives Zertifikat und kein Test gegen eine vorhandene Nextcloud-Instanz.

## Bedienung

Unter Verbindungen → Nextcloud werden Name, HTTPS-Serveradresse, Benutzername und ein Nextcloud-App-Passwort angegeben. Es ist keine feste Serveradresse eingebaut. Für eine Installation im Unterverzeichnis darf die Serveradresse dieses Unterverzeichnis enthalten. Die automatische Einrichtung ergänzt den WebDAV-Dateipfad für den angegebenen Benutzer.

Nach einem fehlgeschlagenen automatischen Versuch wird die manuelle Einrichtung angezeigt. Zugangsdaten und andere Eingaben bleiben erhalten. Die WebDAV-Adresse kann dort ausdrücklich angegeben werden; sie muss zur gleichen HTTPS-Serveradresse gehören. Auch ein Moduswechsel verwirft eine bereits gewählte WebDAV-Adresse nicht. Ein optionaler Unterordner begrenzt den sichtbaren Einstieg, Schreibschutz sperrt Änderungen über diese Verbindung. Ein Abschalten der HTTPS-Zertifikatsprüfung wird nicht angeboten.

Testen und Speichern sind getrennte Aktionen. Beim Speichern wird die Verbindung serverseitig erneut geprüft. Erst danach erscheint sie als Nextcloud-Laufwerk im Arbeitsplatz. Das App-Passwort wird nach Erfolg aus dem Formular entfernt; Schließen und Kontowechsel brechen ausstehende Formularaktionen ab. Die Zugangsdaten werden nicht im Browser-Speicher abgelegt.

Das Laufwerk bietet Ordnernavigation, Verlauf, Download, Upload, Ordner anlegen, Umbenennen und bestätigtes Löschen einzelner Dateien. Dateien werden tatsächlich über Nextcloud/WebDAV übertragen; es handelt sich nicht um Bonni-interne Inhaltsverzeichnis-Verweise. Die Verbindung übernimmt die Rechte des angegebenen Nextcloud-Kontos. Ihr Schreibschutz kann diese Rechte nur weiter einschränken.

## Speicherung und Laufzeit

Die getrennte API liegt unter `/api/system/explorer/workspace/nextcloud-connections`. Die Eigentümerschaft kommt ausschließlich aus der geprüften Core-Anmeldung. Aktive persönliche MEMBER-/ADMIN-Konten mit Personenzuordnung sind vorgesehen. Jede Verbindung ist an das Konto gebunden; fremde IDs geben keinen Zugriff. Die vorhandenen Konto-IDs im CUID-Format bleiben unterstützt.

Ein Datensatz pro Verbindung liegt in SystemSetting unter `personal-nextcloud:<Konto>:<Verbindung>`. Die Zugangsdaten sind ausschließlich mit dem bestehenden Private-Data-Port und dessen vorhandenem Schlüssel versiegelt. Konto und Verbindungs-ID sind an den geschützten Inhalt gebunden. Es gibt keine Ersatzschlüssel und kein neu entwickeltes Verschlüsselungsverfahren. Öffentliche Antworten enthalten weder Passwort noch Ciphertext. Änderungen und Trennen verlangen die aktuelle Revision. Eine geänderte Server-/WebDAV-Adresse oder Benutzeridentität erfordert die erneute Passworteingabe.

Die bestehende Core-Kontolöschung entfernt und überprüft die lokalen Nextcloud-Verbindungsdatensätze innerhalb derselben Transaktion. Sie löscht keine Dateien oder Konten bei Nextcloud. Trennen einer Verbindung entfernt ebenfalls nur die lokale Zuordnung.

Die Übertragung nutzt HTTPS mit normaler Zertifikatsprüfung. DNS-Auflösung und Zielprüfung werden vor jeder Operation vorgenommen; die geprüfte Adresse wird für deren Requests festgehalten. Weiterleitungen werden abgelehnt, statt Zugangsdaten an ein weiteres Ziel zu senden. Öffentliche Nextcloud-Server und private LAN-/ULA-Ziele sind vorgesehen; Loopback, Link-Local-/Metadaten-, Multicast- und nicht spezifizierte Ziele sind gesperrt. Es findet kein Gerätescan statt. Antwortgröße, Laufzeit, Parallelität und Dateigröße sind begrenzt. WebDAV-XML wird mit einem etablierten Parser gelesen; DTDs und Pfade außerhalb des eingestellten Einstiegs werden abgewiesen; Dateieigenschaften werden nur aus dem DAV-Namensraum übernommen. API-Client und Runtime-Proxy wiederholen die Anfragen nicht an einen Ausweichserver.

## Grenzen dieses Schritts

- Höchstens 25 MiB pro Datei. Es gibt keine Hintergrund-Synchronisation oder automatische Vollkopie des gesamten Nextcloud-Kontos nach Bonni.
- Neue Uploads und Umbenennungen überschreiben keine vorhandenen Ziele. Lösch- und Umbenennungsaktionen benötigen eine passende Versionskennung des entfernten Eintrags; zwischenzeitliche Änderungen werden als Konflikt gemeldet.
- Das Löschen von Ordnern ist deaktiviert, auch wenn sie in der Ansicht leer erscheinen. Nextcloud-DAV löscht Ordner rekursiv; eine vorherige Leerprüfung würde gleichzeitige Änderungen nicht zuverlässig ausschließen.
- Mehrdeutige Namen mit kodierten Punkt-/Trennzeichen- oder Steuerzeichenfolgen (auch mehrfach kodiert) werden vor einem Zugriff abgewiesen. Andere erlaubte Satzzeichen und gewöhnliche Prozentzeichen bleiben erhalten.
- Kopieren, Ausschneiden, Einfügen und Übertragungen zwischen Bonni/SMB/Nextcloud gehören noch nicht zu diesem Schritt. Diese Aktionen werden nicht als funktionierende Vorschau ausgegeben.
- Die API kann vorhandene Verbindungen revisionsgebunden ändern, erneut testen und trennen. Die drei Registerkarten stehen in der Reihenfolge Meine Verbindungen · Bonni-Freigaben · Neue Verbindungen. Gespeicherte SMB-/Nextcloud-Verbindungen sowie bereits vorhandene Bonni-Freigaben können angezeigt und geöffnet werden. Bearbeiten, Trennen und das neue Einladungsverfahren benötigen noch ihre vollständige Oberfläche.
- Eine Dateilöschung findet auf Nextcloud statt. Ob dessen eigener Papierkorb greift, hängt von der Nextcloud-Konfiguration ab; der Bonni-Papierkorb und eine Rücknahme in Bonni sind nicht angebunden.
- Anmeldung mit App-Passwort; kein OAuth-/Nextcloud-Login-Flow in diesem Stand. Eigene Zertifizierungsstellen müssen regulär in der Core-Laufzeit vertraut sein. Ein unsicherer Formularschalter ist nicht vorgesehen.
- Die zuletzt bestätigten Portal-/Einstellungsbilder bleiben Layoutentwürfe. Diese Erweiterung ersetzt ihre offene Gesamtintegration nicht und verändert keine StüberlApp-Paketversion.

## Abnahme an der eigenen Nextcloud

1. Den regulären Core-x-Bau-/Zertifizierungsweg und den vorhandenen Private-Data-Schlüssel prüfen. Das Paket ist keine Freigabe zur nachträglichen Änderung eines laufenden produktiven Containers.
2. In Nextcloud ein eigenes App-Passwort für die Verbindung erstellen. In Bonni die tatsächliche HTTPS-Basisadresse und den zugehörigen Benutzer eintragen. Das Passwort ausschließlich in das geschützte Formular eingeben.
3. Automatisch testen; bei abweichendem Installationspfad die von Nextcloud angegebene WebDAV-Dateiadresse manuell eintragen. Zertifikats-, Authentifizierungs- und Pfadfehler müssen verständlich erscheinen. Speichern und erneute Anmeldung prüfen.
4. Zunächst einen dafür vorgesehenen Testordner lesen. Bei erlaubten Schreibrechten eine kleine entbehrliche Testdatei hochladen, herunterladen, umbenennen und nach Bestätigung löschen. Vorhandene Nutzdaten nicht für Löschtests verwenden.
5. Schreibschutz und Nextcloud-Rechte prüfen. Ein zweites persönliches Bonni-Konto darf fremde Verbindungen nicht sehen oder öffnen. Trennen darf keine Nextcloud-Dateien löschen.

## Quellen und Prüfstand

Die Schnittstelle folgt der offiziellen Nextcloud-Dokumentation: [WebDAV-Dateioperationen](https://docs.nextcloud.com/server/stable/developer_manual/client_apis/WebDAV/basic.html) und [Zugriff mit App-Passwort](https://docs.nextcloud.com/server/stable/user_manual/de/files/access_webdav.html). Die implementierte Teilmenge und ihre Grenzen sind oben ausdrücklich beschrieben.

Bau, abschließender Frontend-Bau und Workspace-Typprüfung sind erfolgreich. 190 Core-Unit-Tests und 186 Frontend-Tests bestehen ohne Fehler oder übersprungene Fälle. Zusätzlich bestehen 39 fokussierte Nextcloud-Backend-Tests (darunter neun mit echtem lokalem HTTPS), 40 Browser-/SMB-/Explorer-/Programmfenster-Regressionen sowie sieben Chromium-Prüfgruppen. Der Integrationslauf mit temporärem PostgreSQL besteht einschließlich echter Datenbank-/HTTP-Prüfungen für verschlüsselte Speicherung, Kontotrennung, konkurrierende Revisionen und transaktionale Löschung.

Aktuelle lokale Prüfprotokolle stehen unter `docs/verification/nextcloud-dev49`. Ein künstlicher WebDAV-Server prüft den Transport; künstliche Transporte prüfen die Core-Verwaltung. Diese Tests sind keine Live-Abnahme einer vorhandenen Nextcloud.

Diese Arbeitskopie enthält keinen Git-Verlauf und keinen bearbeitbaren main-Zweig. Der dokumentierte main-Abgleich wird nicht vorgerückt; die eingefrorene Herkunftsreferenz unter `migration/typescript` bleibt unverändert. Die frühere Core-Linie und der tatsächliche NAS-/Container-Bauweg benötigen ihren eigenen Abgleich. Der DEV48-Hinweis auf übernommene Legacy-Pfade im Containerbau gilt weiterhin.
