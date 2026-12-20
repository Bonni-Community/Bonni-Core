# Bonni-Core-0.1.22-x-DEV24 · Rechte und Anbindungen

Stand: 11.12.2026. Geprüft wurde die ausgelieferte DEV23-Quelle; Korrekturen und zusätzliche Prüfungen bilden DEV24. Es wurden ausschließlich temporäre Testdatenbanken, synthetische Konten und kontrollierte Transportfixtures verwendet. BoCo und produktive Anbieter wurden nicht verändert.

## Ergebnis

Es passte noch nicht alles. Eine nachgewiesene Rechteausweitung und Fehler beim Speichern von Anbindungseinstellungen wurden behoben. Auch der Metadatenvertrag zur vorhandenen StüberlApp x wurde korrigiert. Der Hauptbetrieb besteht die unten beschriebenen Prüfungen. Der Redundanzbetrieb hat weiterhin einen konkreten offenen Befund; die vollständige fachliche StüberlApp-x-Anbindung ist ebenfalls offen.

## Behobene Befunde

| Befund | Nachweis und Korrektur |
| --- | --- |
| Benutzerverwalter konnte Administrator anlegen | Mit ausschließlich auth.users.write lieferte POST /api/system/user für ein mitgesendetes Administratorprofil HTTP 201 und erzeugte tatsächlich einen ADMIN. DEV24 verlangt für jede Profilvergabe Administratorrechte. Der gleiche Aufruf liefert jetzt 403 und hinterlässt kein Konto. Die normale Mitgliederanlage bleibt möglich. |
| Dienste für Kontobearbeitung waren schwächer geschützt als ihre Routen | Konto-/Profiländerung, Zugangsdatenänderung und Kontolöschung prüfen auch im Dienst die Administratorberechtigung. Direkte Aufrufe mit einem Benutzerverwalter werden abgewiesen. |
| Unterschiedliche Berechtigungsschreibweisen | Rollen und Berechtigungen werden im Benutzerverwaltungsdienst wie an der HTTP-Grenze normalisiert. Ein ausdrücklich zugewiesenes AUTH_USERS_WRITE funktioniert entsprechend auth.users.write; daraus entstehen keine Administratorrechte. |
| Jitsi-/Web-Bridge-Speicherung war nicht mit dem gerouteten Datenbankclient kompatibel | Die Array-Transaktionen erhielten bereits gestartete normale Promises. Jitsi brach im echten PostgreSQL-Test mit dem Prisma-Fehler ab, dass alle Elemente Prisma-Promises sein müssen. Alle zugehörigen Schreibvorgänge starten jetzt innerhalb interaktiver Transaktionen. Speicherung und Audit sind atomar; ein erzwungener Auditfehler rollt die Einstellungen vollständig zurück. |
| Gleicher Transaktionsfehler beim Abschluss von App-Nachrichten | Erfolgreiche, abgelehnte und fehlgeschlagene Zustellungen schreiben Status und Zustellversuch innerhalb einer Transaktion. Diese drei Fälle wurden mit echten Datenbankeinträgen und synthetischen Modulhandlern geprüft. |
| Metadatenvertrag zur StüberlApp x verletzt | featureParity war in DEV23 ein Text statt des vereinbarten Wahrheitswerts. DEV24 liefert featureParity: false und separat verificationStatus: baseline-tested. Der originale DEV2-Client der StüberlApp x akzeptiert damit das Protokoll wieder. Er meldet DEV24 weiterhin korrekt als noch nicht in seiner eigenen Freigabeliste geprüft. |

## Geprüfte Rechtevergabe

| Vorgang | Ohne Anmeldung | Mitglied ohne Zusatzrechte | Benutzerverwalter mit auth.users.write | Administrator |
| --- | --- | --- | --- | --- |
| Systemkonfiguration, Sicherheit, Backups, Anbindungseinstellungen lesen | 401 | 403 | 403 | erlaubt |
| Normales Mitglied ohne Zugriffsprofil anlegen | gesperrt | gesperrt | erlaubt | erlaubt |
| Administrator-/Modulprofile vergeben | gesperrt | gesperrt | 403 | erlaubt |
| Zugangsdaten oder Kontoprofil ändern, Konto löschen | gesperrt | gesperrt | 403 | erlaubt; weitere fachliche Schutzregeln gelten weiterhin |
| Modulkatalog lesen | 401 | erlaubt | erlaubt | erlaubt |
| Module installieren, aktivieren, deaktivieren, deinstallieren oder löschen | gesperrt | 403 | keine zusätzliche Freigabe durch Benutzerverwaltung | erlaubt; weitere Installationsschutzregeln gelten weiterhin |

Zusätzlich nachgewiesen:

- contacts.read erlaubt Lesen und verweigert Schreiben. Die Löschung dieser Berechtigung wirkt auch bei unverändertem Zugriffstoken.
- Deaktivierte Konten und veränderte Credential-Revisionsstände verlieren mit bestehenden Tokens den Zugriff.
- Parallele HTTP-Anfragen behalten getrennte Identitäten und Berechtigungen.
- SERVICE-Konten erhalten keine interaktive Anmeldung. Ein TERMINAL-Konto erbt weder eine zusätzlich hinterlegte Administratorrolle noch einen Wildcard-Zugriff ohne ein gültiges technisches App-Profil.
- Änderungen an Jitsi-, Web-Bridge- und Matrix-Konfigurationen sowie ein Matrix-Installationskommando verlangen eine Admin-Elevation. Fehlende Bestätigung ergibt 428.

Die Rechtematrix bestätigt die genannten Vorgänge. Sie ist keine Freigabe jeder denkbaren Feldkombination und jedes installierbaren Fremdmoduls.

## Geprüfte Anbindungen

| Verbindung | Tatsächlich geprüft | Grenze |
| --- | --- | --- |
| StüberlApp x DEV2 → Core x DEV24 | Unveränderter vorhandener Client, nur lokale Paketimporte angepasst, gegen die tatsächlich gestartete Core-API. Ergebnis: erreichbar, Protokoll kompatibel, keine fehlende erforderliche Core-Fähigkeit. | DEV2 kennt nur Core DEV22 als geprüfte Version. Deshalb bleiben versionTested und operationalReady false. Die App hat noch keine vollständige aktive Anmeldung, Datenbank-, Buchungs-, Lager- und Kontor-Anbindung. |
| Jitsi | Verschlüsselte Speicherung; keine Geheimnisse in der Konfigurationsantwort; Prüfung der ausgestellten HMAC-JWT-Signatur; nach Modul getrennte Raumnamen; kein unbeabsichtigtes Moderatorrecht; Ablehnung ungültiger Räume und HTTP-Konfiguration; Scriptprobe und Redirect-Ablehnung mit Transportfixture. | Keine echte Konferenz, kein Browser-Medienstrom und kein produktiver Jitsi-Server. |
| Drupal-/TYPO3-Web-Bridge | HTTP-Rechtegrenzen für beide Konfigurationsoberflächen; reale Konfigurationsspeicherung und Audit-Rollback für Drupal; verschlüsselte Geheimnisse; signierte Requests/Responses, Replay-/Manipulations-/Redirect-/Größenabwehr; dauerhafte Speicherung vor Empfangsbestätigung; Duplikat- und Fehlerbehandlung. | Kein produktives CMS und keine reale Bestellung. Die gemeinsamen Transportprüfungen ersetzen keinen vollständigen Test beider CMS-Installationen. |
| Matrix-Manager | HTTP-Admin-/Elevation-Grenzen, Request- und Response-Signaturen, Bindung an Installationskennung und Request-ID, getrennte Status-/Lifecycle-/Konfigurations-/Updatefreigaben. | Kein echter Homeserver-Aufbau oder produktiver Messenger-Durchlauf. |
| Appübergreifende Nachrichten | Synthetische Hocket-/Kontor-Modulhandler mit echter PostgreSQL-Zustellung, Ablehnung, Retry-Zustand, Idempotenz und erlaubter Senderichtung. | Kein vollständiger fachlicher App-zu-App-Buchungsvorgang. |
| Externe Anmeldung und weitere Anbieter | Vorhandene Quelle übertragen; lokale Anmeldung und Rechteauflösung geprüft. | Kein echter OIDC-Login und keine produktiven Zahlungs-/Drittanbieter geprüft. |

Die reguläre TypeScript-StüberlApp wurde nicht als Kompatibilitätsziel verwendet.

## Offener Befund: redundante Transaktionen

Der geroutete Prisma-Client reicht $transaction an den primären Datenbankclient weiter. Einzelne normale Schreibzugriffe können gespiegelt werden; die Änderungen innerhalb dieser Transaktionen werden jedoch nicht vollständig auf die zweite Datenbank übertragen. Im Modus both ist das über die Benutzeranlage reproduzierbar: Das neu angelegte Konto existiert auf der primären Datenbank, fehlt aber auf der redundanten. Weitere gespiegelte abhängige Schreibzugriffe können dadurch Fremdschlüsselfehler melden.

Der Nachweis steht im Feld redundancyDiagnostic von verification/rights-integrations-result.json. Dieser Diagnosebefund wird ausdrücklich getrennt von den erfolgreichen Rechteprüfungen ausgewiesen. Ein erfolgreicher Testlauf bedeutet daher keine Redundanzfreigabe. Die offenen Spiegelungsfehler wurden nicht durch gelockerte Datenbankrechte, abgeschaltete Guards oder einen stillen Testmodus verdeckt.

Erforderlich bleibt eine transaktionssichere Replikationslösung einschließlich Wiederholung, Reihenfolge, Wiederanlauf und Ausfallprüfung. Diese Änderung betrifft den gemeinsamen Datenbankrouter und wurde in dieser Nachprüfung nicht als ungetestete Reparatur eingeführt. DEV24 ist damit kein vollständig abgenommener Stand für redundanten Produktivbetrieb.

## Prüfumfang und Nachweise

- Core x: vollständiger Backend-/Frontend-Build und Typprüfung; 69 vorhandene Backendtests mit eigener PostgreSQL-Instanz; 22 Frontendtests; 12 Transport-/Konfigurationstests; 11 zusätzliche Verbindungstests. Insgesamt 114 Einzeltests.
- Zusätzliche echte HTTP-/Datenbankprüfung: 23 benannte Rechte-/Anbindungsabläufe, gesonderte Redundanzdiagnose sowie bestehender Browser-, Bootstrap-, Local-/Emergency- und Start-/Stopp-Durchlauf.
- main: separate frische npm-Installation, Prisma-Erzeugung, Backend-/Seed-Typprüfung und 54 vorhandene Regressionstests. Die vier geänderten Fachquellen sind zwischen main und x bytegleich. Die Herkunftsreferenz unter migration/typescript bleibt unverändert.
- Stand und Abgleich: main d612daec7cfe7feb045c740be7a56a39116b2111; Übernahme in typescript-sync.json erfasst. DEV24 benennt die x-Lieferung; die reguläre TS-Version wurde dadurch nicht umbenannt.

Wichtige Dateien unter verification: dev23-rights-reproduction.log, rights-integrations-result.json, rights-integrations-http.log, backend-regressions.log, full-core-http-result.json, integration-result.json, main-review-build.log und main-review-tests.log. Die aktuellen Abschlussprotokolle tragen den Präfix dev24. Ältere DEV22-/DEV23-Protokolle bleiben als Herkunftsnachweise erhalten.

Ausgeführt auf Linux x64 mit Node.js 24. Kein produktiver Updatewechsel, BoCo-Deployment, Hardware-, Windows-/ARM- oder vollständiger Ausfalltest.
