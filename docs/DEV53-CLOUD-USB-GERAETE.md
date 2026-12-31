# Cloud-Verbindungen, Server-USB und Geräteordner · Core DEV53

19. Dezember 2026. Dieser Stand erweitert die aktiven TypeScript-Workspaces von Bonni-Core-x um OneDrive, Google Drive, Dropbox, Box, freigegebene USB-Laufwerke des Core-Servers und lokale Geräteordner. Die Oberfläche verwendet dafür den gemeinsamen Dateibrowser im Arbeitsplatz. Die Prüfungen arbeiten mit lokalen Testdaten; eine Anmeldung bei echten Anbietern, ein physischer USB-/NAS-Test oder eine Installation auf BoCo fand nicht statt.

## Cloud-Verbindungen verwenden

Unter Neue Verbindungen den Anbieter auswählen, einen Namen und bei Bedarf eine Anbieter-Ordner-ID als Einstieg angeben. Schreibschutz begrenzt die Verbindung auf lesende Aktionen. Die Anmeldung öffnet die offizielle Anmeldeseite des Anbieters; Bonni verlangt dafür kein Anbieterpasswort. Erst nach erfolgreicher Anmeldung und Prüfung entsteht das persönliche Laufwerk. Ohne eingerichtete OAuth-Anwendung wird der erforderliche Konfigurationsschritt angezeigt, kein verbundenes Laufwerk vorgetäuscht.

| Anbieter | Standard bei leerer Ordner-ID | Abweichender Einstieg |
| --- | --- | --- |
| OneDrive | Stamm des angemeldeten Laufwerks über Microsoft Graph `/me/drive` | ID eines Ordners dieses Laufwerks |
| Google Drive | Stammordner `root` | Google-Drive-Ordner-ID |
| Dropbox | Stamm des zugelassenen Dropbox-Bereichs | Dropbox-Ordner-ID mit `id:` |
| Box | Stammordner `0` | Numerische Box-Ordner-ID |

Das Feld erwartet eine Anbieter-ID, keinen Windows-/Linux-Pfad und keine beliebige Freigabe-URL. Der OneDrive-Adapter verwendet den globalen Microsoft-Graph-Dienst; eine allgemeine SharePoint-/Teams-Laufwerksauswahl wird damit nicht geliefert. Die tatsächlich sichtbaren Inhalte hängen zusätzlich von den Berechtigungen der registrierten Anwendung und des angemeldeten Kontos ab.

Ordnernavigation, Verlauf, Download, Upload einer neuen Datei, Ordner anlegen, Umbenennen im selben Ordner und bestätigtes Löschen einzelner Dateien sind angebunden. Dateien werden bei diesen Aktionen tatsächlich vom beziehungsweise zum Anbieter übertragen. Eine automatische Spiegelung in Bonni, Hintergrund-Synchronisation oder neue gemeinsame Inhaltsverwaltung aller Anbieter ist nicht enthalten. Kopieren/Ausschneiden/Einfügen zwischen Verbindungen oder zwischen Bonni und einer Cloud bleibt offen.

Es gelten höchstens 25 MiB pro Datei und 5.000 Einträge pro Ordnerliste; Antworten, Laufzeit und Parallelität sind ebenfalls begrenzt. Cloud-Ordner können in diesem Stand nicht gelöscht werden. Es gibt keine rekursive Löschfunktion oder automatische Überschreiboption. Eine Dateilöschung wirkt beim Anbieter und kann dort endgültig sein; Bonni bietet dafür keinen eigenen Papierkorb oder Rückgängig-Schritt.

Nicht unterstützte Elemente bleiben als deaktivierte Einträge sichtbar: OneDrive-Verweise und Pakete, Google-Workspace-Dokumente und Verknüpfungen, nicht herunterladbare beziehungsweise verlinkte Dropbox-Elemente sowie Box-Weblinks. Ein automatischer Export von Google-Dokumenten ist nicht implementiert.

Vorhandene Dateien werden über stabile Anbieter-IDs angesprochen. Gleichnamige Google-Dateien bleiben dadurch unterscheidbar. Der interne Transportpfad enthält getrennte ID- und Neuname-Segmente; die Oberfläche zeigt dazu lesbare Ordnernamen. Jeder Zugriff prüft die Elternfolge bis zum eingestellten Einstieg. Diese Navigationsgrenze ergänzt die Anbieterberechtigungen; sie ersetzt keine vom Anbieter erzwungene Kontobeschränkung bei gleichzeitigen entfernten Verschiebungen.

Konflikte werden mit den jeweiligen Anbieterfunktionen behandelt. OneDrive und Box verwenden verfügbare ETag-Bedingungen, Dropbox verwendet unter anderem Dateirevisionen und Uploads mit deaktivierter automatischer Umbenennung. Google-Neuanlagen prüfen Namen vorab, besitzen aber keine allgemeine atomare Namenssperre; gleichzeitige Aktionen können doppelte Namen erzeugen. Auch nicht jeder entfernte Umbenennungs-/Löschendpunkt bietet eine gleich starke Versionsbedingung. Eine universelle atomare Garantie gegen parallele Änderungen wird nicht behauptet.

## OAuth als Administrator einrichten

Vor der ersten echten Anmeldung muss der Betreiber beim jeweiligen Anbieter eine OAuth-Anwendung registrieren und die exakte Rücksprungadresse hinterlegen. App-Registrierung, Anbieterfreigaben, Kontotypen und gegebenenfalls Anbieterverifizierung bleiben erforderlich; vorhandene produktive App-Schlüssel wurden hier nicht eingerichtet.

`PUBLIC_BASE_URL` muss der ausdrücklich konfigurierte öffentliche HTTPS-Ursprung von Bonni sein, beispielsweise `https://bonni.example.org`. Ein Port ist möglich; zusätzliche Pfade, Benutzerinformationen, Query oder Fragment sind nicht zulässig. Die Rücksprungadresse wird daraus erzeugt, niemals aus einem vom Browser gesendeten Host-/Forwarded-Header.

| Anbieter | Exakt zu registrierende Rücksprungadresse beim Beispielursprung |
| --- | --- |
| OneDrive | `https://bonni.example.org/api/system/explorer/workspace/cloud-oauth/callback/onedrive` |
| Google Drive | `https://bonni.example.org/api/system/explorer/workspace/cloud-oauth/callback/google` |
| Dropbox | `https://bonni.example.org/api/system/explorer/workspace/cloud-oauth/callback/dropbox` |
| Box | `https://bonni.example.org/api/system/explorer/workspace/cloud-oauth/callback/box` |

Der in der Konfigurationsoberfläche angezeigte Wert für die eigene Installation ist maßgeblich. Den Beispielhost nicht unverändert übernehmen.

Client-ID und Client-Geheimnis können mit `SYSTEM_ADMIN` im Anbieterformular hinterlegt werden. Zusätzlich ist ein aktives persönliches MEMBER-/ADMIN-Konto mit zugeordneter Person erforderlich. Die Daten werden über den bestehenden Private-Data-Port versiegelt gespeichert. Öffentliche Antworten enthalten nur die öffentliche Client-ID und die Information, ob ein Geheimnis hinterlegt ist. Ein Wechsel der Client-ID verlangt eine erneute Geheimniseingabe. Gleichzeitige Konfigurationsänderungen sind revisionsgebunden.

Alternativ kann der Betreiber vollständige Umgebungsvariablenpaare setzen:

| Anbieter | Client-ID | Client-Geheimnis |
| --- | --- | --- |
| OneDrive | `BONNI_CLOUD_ONEDRIVE_CLIENT_ID` | `BONNI_CLOUD_ONEDRIVE_CLIENT_SECRET` |
| Google Drive | `BONNI_CLOUD_GOOGLE_CLIENT_ID` | `BONNI_CLOUD_GOOGLE_CLIENT_SECRET` |
| Dropbox | `BONNI_CLOUD_DROPBOX_CLIENT_ID` | `BONNI_CLOUD_DROPBOX_CLIENT_SECRET` |
| Box | `BONNI_CLOUD_BOX_CLIENT_ID` | `BONNI_CLOUD_BOX_CLIENT_SECRET` |

Ein gesetztes Paar hat Vorrang und ist im Formular schreibgeschützt. Beide Werte leer beziehungsweise nicht gesetzt lassen die gespeicherte Administratorkonfiguration zu. Ein nur teilweise gesetztes oder ungültiges Paar bleibt eine fehlerhafte Betreiberkonfiguration; es wird nicht mit einem Datenbankgeheimnis ergänzt. Die vorhandene Private-Data-Konfiguration einschließlich `MODULE_PRIVATE_DATA_SECRET` bleibt erforderlich. Für diese Erweiterung keinen bestehenden Produktionsschlüssel ersetzen.

Die registrierte vertrauliche Webserver-Anwendung muss die von Bonni angefragten Berechtigungen erlauben. Die Anmeldung fordert abhängig vom Schreibschutz folgende Scopes an:

| Anbieter | Lesen | Lesen und Schreiben |
| --- | --- | --- |
| OneDrive | `offline_access Files.Read` | `offline_access Files.ReadWrite` |
| Google Drive | `https://www.googleapis.com/auth/drive.readonly` | `https://www.googleapis.com/auth/drive` |
| Dropbox | `files.metadata.read files.content.read` | Zusätzlich `files.content.write` |
| Box | `root_readonly` | `root_readwrite` |

Google wird zusätzlich mit `access_type=offline` und `prompt=consent`, Dropbox mit `token_access_type=offline` angefragt. Ob diese Freigaben für die vorhandene App-Registrierung bereits zugelassen sind, bleibt bei der Anbieterabnahme zu prüfen.

Die Anmeldung verwendet die etablierte Bibliothek `oauth4webapi`, PKCE mit S256 und einen einmal verwendbaren, kontogebundenen Anmeldevorgang mit zehn Minuten Gültigkeit. Ein zwischenzeitlicher Wechsel der Betreiberkonfiguration macht offene Anmeldungen ungültig. Der öffentliche Callback dient ausschließlich der Rückgabe an die anstoßende Oberfläche; der Codeaustausch erfolgt erst über die authentifizierte, kontogebundene Abschlussanfrage. Client-Geheimnisse, Access- und Refresh-Tokens erscheinen nicht in Verbindungsantworten oder im Browser-Dauerspeicher.

Tokens sind an Bonni-Konto und Verbindung gebunden und versiegelt gespeichert. Eine unklare oder unterbrochene Refresh-Token-Rotation verlangt eine erneute Anmeldung, statt ein möglicherweise bereits verbrauchtes Token automatisch erneut zu senden. Anbieterwechsel, ein anderer Einstiegsordner oder die Erweiterung von Lesen auf Schreiben verlangen ebenfalls eine neue Autorisierung. Trennen und Kontolöschung entfernen lokale Verbindungsdaten, Tokens und offene Anmeldungen; entfernte Cloud-Dateien werden dabei nicht gelöscht.

Der gemeinsame HTTPS-Transport verwendet festgelegte offizielle API-/OAuth-Ziele, geprüfte Zertifikate, öffentliche DNS-Ziele und eine für die Anfrage festgehaltene Zieladresse. Es gibt keine automatische Weiterleitungsverfolgung. Erforderliche Download-Weiterleitungen werden gesondert auf bekannte Anbieterziele geprüft; signierte Downloadziele erhalten weder Bearer-Token noch Cookies. Lokale Testausnahmen sind ausschließlich Konstruktorinjektionen in Tests, keine Formulareinstellung.

## USB-Laufwerk auf NAS oder Core-Server freigeben

Server-USB ist getrennt von einem am Endgerät ausgewählten Ordner. Der Betreiber hängt ein vorhandenes Laufwerk zunächst im Betriebssystem ein und veröffentlicht es ausdrücklich über `BONNI_USB_VOLUMES_JSON`. Bonni durchsucht, mountet, formatiert oder entfernt keine Datenträger.

Beispiel für den Inhalt dieser Umgebungsvariablen:

```json
[
  {
    "id": "usb1",
    "label": "Vereins-USB",
    "path": "/mnt/bonni-usb1",
    "readOnly": true,
    "accounts": ["ACCOUNT_ID"]
  }
]
```

`ACCOUNT_ID` durch die interne Bonni-Konto-ID ersetzen, nicht durch eine E-Mail-Adresse oder einen Benutzernamen. `accounts: ["*"]` würde ausdrücklich alle berechtigten aktiven persönlichen Konten zulassen. Höchstens 32 Laufwerke können veröffentlicht werden. Ohne Konfiguration wird kein USB-Laufwerk angeboten.

`path` muss ein absoluter, eigener Mountpunkt innerhalb der tatsächlich laufenden Core-Umgebung sein. `/`, symbolische Links oder ein bloß vorhandener gewöhnlicher Ordner werden nicht als Laufwerk akzeptiert. Im Container muss der Betreiber den vorgesehenen Host-Mount ausdrücklich an diesen Laufzeitpfad binden. Wird nur ein Unterordner freigegeben, benötigt dieser einen eigenen Bind-Mount am konfigurierten Ziel. Die Compose-Umgebungsvariable allein stellt keinen Mount her. Weder ein privilegierter Container noch die Weitergabe roher `/dev`-Geräte ist dafür vorgesehen.

Steckt der USB-Datenträger an einem anderen NAS als dem Core-Host, ist er dadurch noch nicht lokal erreichbar. Dafür die NAS-Freigabe über die vorhandene SMB-Anbindung verbinden oder vom Betreiber im Core-System regulär einhängen lassen. DEV53 installiert keinen neuen Fernzugriffsdienst auf einem NAS.

Für lesenden Zugriff sind ein schreibgeschützter Bind-Mount und `readOnly: true` möglich. Schreiben verlangt passende Betriebssystemrechte, einen beschreibbaren Mount sowie Schreibfreigabe sowohl am veröffentlichten Laufwerk als auch an der persönlichen Verbindung. Kontoaktivität und Laufwerksberechtigung werden bei jeder Anfrage erneut geprüft. Die Oberfläche erhält nur Laufwerks-ID, Name, Schreibschutz und Verfügbarkeit; sie kann keinen beliebigen Hostpfad übermitteln.

Der Node-/TypeScript-Dateiworker benötigt Linux mit zugänglichen `/proc`-Mount- und Dateideskriptorinformationen sowie eine gültige Core-Integritätsprüfung. Er bindet den geöffneten Einstiegsordner an Mount-ID und Gerät. Unterordner und finale Dateien müssen zu diesem Mount gehören; Symlinks und fremde eingebundene Mounts werden nicht durchlaufen. Bei fehlendem oder geändertem Mount schlägt der Zugriff geschlossen fehl. Symlinks und besondere Dateitypen werden nur deaktiviert angezeigt.

Angebunden sind Lesen, Download, neue Datei hochladen, Ordner anlegen, Umbenennen sowie Löschen einzelner Dateien und leerer Ordner. Neue Uploads verwenden exklusives Anlegen. Ein abgebrochener Upload kann eine unvollständige neu angelegte Datei hinterlassen. Es gibt keine rekursive Löschung. Die Grenzen von 25 MiB und 5.000 Listeneinträgen gelten auch hier; Laufzeit, Ausgabegröße und Zahl aktiver Worker sind begrenzt.

Für USB-Umbenennungen steht in Node gewöhnliches POSIX-`rename` zur Verfügung. Ein vorhandenes Ziel wird vorher abgewiesen, aber die Prüfung ist keine atomare `RENAME_NOREPLACE`-Operation: Eine parallele Betriebssystemaktion kann dazwischen ein Ziel anlegen, das anschließend ersetzt wird. Die Verbindung meldet deshalb `atomicNoReplace: false`. Die entsprechenden FTP-/FTPS-Umbenennungen besitzen ebenfalls keine allgemeine atomare Nicht-Überschreiben-Garantie; diese Erweiterung hebt die dokumentierte DEV51-Grenze nicht auf. Trennen und Kontolöschung entfernen nur Bonni-Verbindungsdatensätze, keine Dateien auf dem Datenträger.

## App Folder und iCloud-Ordner am Endgerät

Ein Geräteordner wird bei einem direkten Benutzerklick über den nativen Ordnerdialog ausgewählt, soweit der Browser in sicherem Kontext `showDirectoryPicker` unterstützt. Der gewählte iCloud-Ordner muss bereits auf diesem Gerät synchronisiert sein. Diese Anbindung verwendet keine Apple-Anmeldung oder neue iCloud-Cloud-API.

Fehlt der erforderliche Ordnerdialog, bietet das iCloud-Formular den vorhandenen Weg **Dateien in Bonni hochladen** an. Das ist ein ausdrücklich ausgelöster Import, kein dauerhaft verbundenes Laufwerk. Gerade bei Safari/iPad entscheidet die tatsächlich verfügbare Browserfunktion; eine native Safari-/Apple-Abnahme fand nicht statt.

App Folder bietet zusätzlich **App-Ordner in diesem Browser** über OPFS. Dieser Ordner gehört zum Browserprofil und zum geprüften Bonni-Kontobereich, nicht zum normalen Betriebssystem-Dateibaum oder zu iCloud. OPFS-Dateien können nach dem Abmelden erhalten bleiben und vom selben Konto später erneut geöffnet werden. Das Löschen der Browser-Websitedaten entfernt sie. Eine Verschlüsselung oder ein Schutz gegen Personen mit Kontrolle über dieses Browserprofil wird damit nicht zugesagt.

Geräte-Handles bleiben im Arbeitsspeicher der aktiven Kontositzung. Abmelden, Sitzungswiderruf oder Kontowechsel verwerfen die Referenzen und machen ausstehende Aktionen ungültig. Die Handles werden nicht im originweiten IndexedDB-/LocalStorage-Speicher oder auf dem Server abgelegt; Betriebssystem-/Browserfreigaben selbst verwaltet weiterhin der Browser. Dateien bleiben lokal, bis sie ausdrücklich übertragen werden.

Lesen und Download sind angebunden. Upload hängt zusätzlich von `createWritable` ab; Ordner anlegen und nichtrekursives Löschen sind bei entsprechenden Rechten möglich. Umbenennen bleibt für Geräteordner deaktiviert. Es gelten ebenfalls 25 MiB und 5.000 Listeneinträge. Schreibaktionen werden pro Verbindung geordnet und prüfen vorhandene Ziele. Die Browser-API bietet jedoch keine portable atomare Exklusiv-Neuanlage gegenüber parallelen Änderungen anderer Programme.

Der gesonderte Punkt Mobilgeräte erhält mit DEV53 keine neue Transportimplementierung.

## Nachweise und noch erforderliche Abnahme

Die fokussierten Prüfungen umfassen lokale HTTPS-Wire-Tests für die Cloud-Adapter und den gemeinsamen HTTP-Transport, OAuth-/Konfigurations-, Eigentümer-, Revisions- und Routenprüfungen sowie PostgreSQL-Integrationsfälle. Temporäre Zertifikate und Testkonten gehören ausschließlich zu den lokalen Fixtures. Tests prüfen unter anderem Weiterleitungs-/Token-Grenzen, begrenzte Antworten, Zeitablauf und späte DNS-Ergebnisse sowie die eindeutige Verarbeitung von Anbieter-IDs.

USB-Prüfungen verwenden einen temporär signierten Core-Teststand und lokale temporäre Linux-Verzeichnisse. Eine ausschließlich im Test konstruierbare Ausnahme erlaubt dort nicht gemountete Verzeichnisse; der Produktions-Mountzwang wird separat auf Ablehnung geprüft. Mount-ID-/Geräteprüfungen und Workerbegrenzung besitzen eigene Regressionen. Das ersetzt keine Abnahme eines physischen Laufwerks oder NAS-Bind-Mounts.

Die Frontend-Nachweise unter `docs/verification/cloud-dev53` verwenden synthetische API-/OAuth-Antworten. Die Geräteprüfung unter `docs/verification/cloud-dev53/device` nutzt echtes temporäres Chromium-OPFS und künstliche native Picker-Handles. Sie prüft auch Kontowechsel, Import-Fallback und das Unterbinden unbeabsichtigter Requests. Es werden keine echten Anbieter-, Apple-, NAS- oder Nutzerdateien angesprochen. Die abschließenden Gesamttestzahlen werden im vollständigen DEV53-Prüfbericht dokumentiert; diese Beschreibung ersetzt sie nicht.

Für eine Live-Abnahme sind die eigenen App-Registrierungen, Rücksprungadressen, Konten und ein entbehrlicher Testordner erforderlich. Server-USB benötigt zusätzlich den tatsächlichen Betriebssystem-/Container-Mount. Erst dort lassen sich Anbieterzustimmungen, reale Rechte, Upload/Download, Konflikte, Trennen und Geräteverlust vollständig prüfen.

Die Runtime-Compose-Vorlage reicht `PUBLIC_BASE_URL`, die acht optionalen Anbieter-Zugangswerte und `BONNI_USB_VOLUMES_JSON` an die Core-Slots weiter. Die `.env.example`-Dateien enthalten auskommentierte Platzhalter. Mounts werden nicht automatisch angelegt. Es wurde kein Container-Image gebaut; die übernommene Legacy-Docker-Zusammenstellung ist für die aktive x-Struktur weiterhin separat zu verifizieren. Produktionszertifizierung und Installation sind mit diesem lokalen Stand nicht erfolgt.

Diese Arbeitskopie enthält keinen bearbeitbaren main-Zweig und keinen Git-Verlauf. Die eingefrorene TypeScript-Herkunft bleibt unverändert; ein neuer main-Abgleich wird nicht behauptet. Die vollständig abgestimmte Portal-Gestaltung bleibt eine eigene Integrationsaufgabe.

## Offizielle Grundlagen

Die folgenden primären Dokumentationen wurden für die implementierte Teilmenge geprüft. Die Unterstützung wird durch die oben beschriebenen Grenzen bestimmt, nicht durch den vollständigen Funktionsumfang der jeweiligen Anbieter-API.

- Microsoft Graph: [Ordnerinhalt](https://learn.microsoft.com/en-us/graph/api/driveitem-list-children?view=graph-rest-1.0), [Dateidownload](https://learn.microsoft.com/en-us/graph/api/driveitem-get-content?view=graph-rest-1.0).
- Google Drive: [Dateiliste](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list), [Webserver-OAuth](https://developers.google.com/identity/protocols/oauth2/web-server).
- Dropbox: [Dateizugriff](https://docs.dropboxapi.com/dropbox-api/docs/file-access), [OAuth](https://docs.dropboxapi.com/dropbox-api/docs/oauth), [Upload](https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/files/upload), [Löschen mit Revision](https://docs.dropboxapi.com/dropbox-api/api-reference/user-endpoints/files/delete-v-2).
- Box: [Ordnerinhalt](https://developer.box.com/reference/get-folders-id-items), [Neue Datei hochladen](https://developer.box.com/reference/post-files-content), [Download](https://developer.box.com/reference/get-files-id-content), [OAuth](https://developer.box.com/guides/authentication/oauth2).
- Browser: [Chrome File System Access](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access), [WebKit zu OPFS](https://webkit.org/blog/12257/the-file-system-access-api-with-origin-private-file-system/). Die historische WebKit-Beschreibung ist kein Nachweis aktueller Safari-Picker-Unterstützung; dafür wird die Fähigkeit zur Laufzeit geprüft.
