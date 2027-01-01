# Persönliche SMB-Verbindungen · Core DEV48

19. Dezember 2026. Lokal gebauter Entwicklungsstand für die spätere Prüfung auf dem NAS. Keine Installation oder Verbindung auf BoCo; kein echter NAS-/SMB-Test durchgeführt.

## Bedienung

Unter Verbindungen → Computer/Netzwerk (SMB) werden Anzeigename, Server/IP, Freigabe und Zugangsdaten eingetragen. Eine feste NAS-Adresse ist nicht eingebaut. Die automatische Einrichtung verwendet beim ersten Anlegen Port 445, SMB-2/3-Aushandlung und erforderliche Signierung. Sie sucht keine Geräte im Netzwerk.

Schlägt der Verbindungstest fehl, öffnet sich die manuelle Einrichtung; die bisherigen Eingaben und eine verständliche Fehlermeldung bleiben erhalten. Manuell sind Port, Domäne, Unterordner, SMB-Version und Verbindungsschutz einstellbar. Auch ein erneuter automatischer Versuch erhält ausdrücklich gewählte Werte wie einen eigenen Port, SMB 3 oder erforderliche Verschlüsselung. Der Moduswechsel ist kein Zurücksetzen. SMB 1 und ein Abschalten des Verbindungsschutzes werden nicht angeboten.

Testen und Speichern sind getrennt. Nach einem erfolgreichen Test bleibt Speichern eine ausdrückliche Aktion. Der Server prüft beim Speichern erneut; erst nach erfolgreicher Serverantwort erscheint das Laufwerk im Arbeitsplatz. Das Formular verwirft das Passwort nach erfolgreichem Speichern und bricht ausstehende Aktionen bei Kontowechsel oder Schließen ab. Die Zugangsdaten werden nicht im Browser-Speicher abgelegt.

Gespeicherte Laufwerke öffnen den echten SMB-Browser statt des Vorschauadapters. Vorhanden sind Ordnernavigation/Verlauf, Einfach-/Doppelklick, Download, Upload, Ordner anlegen, Umbenennen und bestätigtes Löschen von Dateien bzw. leeren Ordnern. Schreibschutz und NAS-Rechte gelten zusätzlich zur Bonni-Kontoprüfung. Das Backend bietet außerdem revisionsgebundenes Ändern, erneutes Testen und Trennen einer gespeicherten Verbindung; eine vollständige neue Verbindungsverwaltungsoberfläche gehört nicht zu diesem Schritt.

## Technischer Umfang

Die API liegt unter `/api/system/explorer/workspace/connections`. Das Konto stammt ausschließlich aus der geprüften Core-Anmeldung. Aktive persönliche MEMBER-/ADMIN-Konten mit Personenzuordnung sind zugelassen. Verbindungs-IDs werden pro Konto geladen; fremde Kontoangaben im Request werden abgewiesen. Vorhandene CUID-Konto-IDs bleiben unterstützt.

Pro Verbindung wird ein Datensatz in SystemSetting gespeichert; Zugangsdaten sind ausschließlich über den vorhandenen `bonni.private-data/v1`-Port versiegelt. Die Bindung berücksichtigt Konto und Verbindungs-ID; es gibt keine neuen selbst entwickelten Verschlüsselungsverfahren und keine Ersatzschlüssel. Öffentliche Antworten enthalten kein Passwort oder Ciphertext. Beim Ändern schützen Revisionen vor verloren gegangenen Änderungen. Ein neues Ziel oder eine geänderte Identität erfordert die erneute Passworteingabe.

Bei der bestehenden Core-Kontolöschung werden nur die lokalen Verbindungs-/Zugangsdaten innerhalb derselben Transaktion entfernt und ihre Abwesenheit überprüft. Dabei werden keine entfernten NAS-Dateien gelöscht.

Der Transport verwendet ausschließlich den offiziellen Samba-Client `/usr/bin/smbclient`, ohne Shell, Mount oder SMB-Server. Er bekommt eine private temporäre Anmeldedatei; Passwort, Benutzer und Domäne stehen nicht in Prozessargumenten oder der Kindprozess-Umgebung. Ausgabe, Dateigröße, Laufzeit und Parallelität sind begrenzt. API-Client und Runtime-Proxy wiederholen SMB-Anfragen nicht an einen Ausweichserver.

## NAS-Voraussetzungen und Betriebsgrenze

- Das NAS benötigt die passende Core-x-Laufzeit mit Node 24 und dem regulär gebauten Samba-Client. Der Client ist im aktualisierten regulären Container-Bau vorgesehen. Ein Container-Image wurde hier nicht gebaut oder produktiv zertifiziert; der bisherige Containerbau enthält auch übernommene Legacy-Pfade, deren tatsächlicher NAS-Bauweg separat abzugleichen ist. Keine nachträgliche Paketinstallation in einen laufenden produktiven Container vornehmen.
- Der vorhandene MODULE_PRIVATE_DATA_SECRET muss korrekt eingerichtet sein. Einen bestehenden Schlüssel nicht neu erzeugen oder ersetzen; sonst können gespeicherte Geheimnisse unlesbar werden.
- Der Client ist standardmäßig deaktiviert. Ein Betreiber muss die vertrauenswürdige NAS-Umgebung ausdrücklich mit `BONNI_SMB_TRUST_SERVER_REFERRALS=true` freigeben. Solange dies fehlt, wird SMB_REFERRAL_POLICY_REQUIRED gemeldet, bevor DNS, Zugangsdaten-Datei oder Clientprozess gestartet werden.
- Grund: Der unveränderte Samba-Client kann DFS-Verweise eines Servers auf weitere Server/Freigaben verfolgen. Die erste IP wird geprüft und mit `-I` festgehalten; dies ist keine Egress-Sandbox. NAS und seine Verweise müssen vertrauenswürdig oder durch die Betreiberumgebung begrenzt sein. Die Freigabe ist ausschließlich Serverkonfiguration, kein schaltbarer Browserparameter.
- Private LAN-/ULA-Adressen einschließlich der ausdrücklich eingetragenen eigenen NAS-LAN-Adresse sind vorgesehen. Loopback und öffentliche Ziele sind standardmäßig gesperrt; ihre gesonderten Betreiberoptionen stehen in `.env.example`. Link-Local-/Metadaten-, Multicast- und nicht spezifizierte Ziele bleiben abgewiesen. Es findet kein Netzwerkscan statt.
- Eine SMB-Freigabe benötigt einen eigenen auf dem NAS berechtigten Zugang. Die NAS-ACLs sind die maßgebliche Dateiberechtigung. Ein eingestellter Unterordner begrenzt die angeforderten relativen Pfade; er stellt keine zusätzliche Sicherheitsgrenze gegenüber einem vom NAS selbst bereitgestellten DFS-/Verknüpfungsziel dar.

`node tools/smb-nas-preflight.ts` meldet auf dem NAS nur lokale Voraussetzungen und Versionen; es nimmt keine Zugangsdaten oder Freigabeadresse entgegen und führt keinen Freigabezugriff aus. Das ist noch kein erfolgreicher Verbindungstest.

## Echte Abnahme ausschließlich auf dem NAS

1. Core-x-Version und regulären NAS-Bauweg abgleichen, Client und vorhandenen Private-Data-Schlüssel prüfen; das bisherige Legacy-Core wird durch diese x-Lieferung nicht automatisch unterstützt.
2. Nur für die eigene vertrauenswürdige NAS-Umgebung die Betreiberfreigabe einrichten. BoCo bleibt unverändert. Die Core-Oberfläche über ihren geschützten Zugang öffnen.
3. Als persönliches Mitglied eine bestehende NAS-Freigabe frei eintragen. Automatischen Test prüfen. Anschließend absichtlich eine ungeeignete Port-/Freigabeangabe in einer Testkonfiguration verwenden und den Wechsel auf Manuell samt Erhalt der Eingaben kontrollieren.
4. Richtige Werte setzen, erforderliche SMB-Version/Schutzoption wählen, erneut testen und erst danach speichern. Prüfen, ob das Laufwerk im Arbeitsplatz erscheint und nach erneuter Anmeldung erhalten bleibt.
5. Zuerst eine dafür angelegte Testfreigabe lesen. Nur bei ausdrücklicher Schreibberechtigung eine kleine entbehrliche Testdatei hochladen, herunterladen, umbenennen und nach Bestätigung löschen; einen selbst angelegten leeren Testordner ebenfalls prüfen. Keine vorhandenen Nutzdaten für Löschtests verwenden.
6. Zweites persönliches Konto: keine fremden Verbindungen oder Zugangsdaten sichtbar. Trennen entfernt die lokale Zuordnung, nicht den NAS-Inhalt. NAS-ACL-Schreibsperren und fehlerhafte Passwörter müssen als Fehler erscheinen.

## Bekannte Grenzen

Dateiübertragungen sind derzeit auf 25 MiB pro Datei begrenzt; Ordnerlisten und Parallelität sind ebenfalls begrenzt. Rekursives Löschen, Papierkorb-Rücknahme, Kopieren/Ausschneiden/Einfügen und Übertragungen zwischen SMB und anderen Verbindungen sind in diesem Schritt nicht implementiert und werden nicht als funktionierende Vorschau ausgegeben. Ein bestätigtes Löschen im SMB-Browser löscht unmittelbar auf der Freigabe.

Der CLI-Adapter akzeptiert nur sicher serialisierbare Namen; unter anderem Steuerzeichen, Semikolon, Anführungszeichen, Apostroph und Wildcards sowie mehrdeutige Pfadkomponenten werden abgewiesen. Zugangsdaten mit führenden/nachlaufenden Leerzeichen oder Steuerzeichen werden nicht still verändert, sondern abgelehnt. Windows-Anmeldedomänen/Kerberos-SSO oder Gastzugang werden nicht automatisch eingerichtet. NAS-spezifische Zeichensätze, Samba-Versionen und tatsächliche Ausgabeformate benötigen die echte Abnahme.

Uploads verwenden einen zufälligen `.bonni-upload-*`-Namen und anschließend Umbenennen ohne Überschreibungsoption. Bei einer unterbrochenen Übertragung kann eine temporäre Datei liegen bleiben; es wird nicht ersatzweise eine bestehende Zieldatei gelöscht. Während einer fehlgeschlagenen/zeitlich unklaren Mutation wird vor weiteren Schreibaktionen erneut geladen.

Die freigegebenen Portal-/Einstellungsbilder und die dreigeteilte neue Verbindungsübersicht bleiben Layoutentwürfe; dieser Schritt verdrahtet den vorhandenen Dialog und führt die SMB-Funktion ein. Die zuvor beanstandete generische Desktop-Hülle ist damit nicht als Portal freigegeben. Andere Anbieter bleiben Einrichtungsvorschauen.

## Quellen

- Offizielle Samba-Client-Dokumentation: https://www.samba.org/samba/docs/current/man-html/smbclient.1.html
- Lokaler Nachweis und abschließender Prüfbericht stehen in `docs/verification/smb-dev48/` sowie im begleitenden NAS-Prüfbericht. Lokale Datenbank-, Prozess- und Browserfixtures sind kein Nachweis eines echten NAS-Zugriffs.
- Main-Git-Verlauf fehlt im gelieferten ZIP. Der dokumentierte main-Abgleich wird nicht vorgerückt; die eingefrorene migration/typescript-Referenz bleibt unverändert.
