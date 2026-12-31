# Native NFC- und Presence-Verwaltung

Dieser nachfolgende Migrationsschritt vom 25. Dezember 2026 übernimmt elf
bestehende Fachoperationen in native NestJS-Controller auf Fastify: drei
NFC-Verwaltungsoperationen, sechs Presence-Verwaltungsoperationen und zwei
öffentliche Presence-Bridge-Leseoperationen. Die früheren Fachhandler dieser
Operationen sind entfernt. Das Frontend und die bestehenden Schnittstellen
bleiben erhalten; dieser Schritt ist keine Fertigmeldung des gesamten Bauplans.

## Operationen und Rechte

In der Tabelle bezeichnet `U` die kanonische Basis `/api/system/user` und
`B` die öffentliche Bridgebasis `/api/bridge/presence`.
Benutzerverwaltung bedeutet eine vollständig verifizierte Core-Sitzung und
`SYSTEM_ADMIN` oder `auth.users.write`.

| Methode | Kanonischer Pfad | Bestehende Operation | Berechtigung |
| --- | --- | --- | --- |
| GET | `U/members/:memberId/nfc` | Öffentliche NFC-/Barcode-Metadaten des Mitglieds listen | Benutzerverwaltung |
| POST | `U/members/:memberId/nfc` | NFC-/Barcode-Medium registrieren | Benutzerverwaltung |
| POST | `U/members/:memberId/nfc/:tagId/revoke` | Medium widerrufen | Benutzerverwaltung |
| GET | `U/presence` | Anwesenheitsübersicht lesen | Benutzerverwaltung |
| POST | `U/presence` | Anwesenheit über Mitglied oder bestehenden Code setzen | Benutzerverwaltung |
| POST | `U/presence/settings` | Anwesenheitszeitfenster setzen | Zusätzlich `SYSTEM_ADMIN` |
| GET | `U/presence/bridges` | Bridge-Metadaten listen | Zusätzlich `SYSTEM_ADMIN` |
| POST | `U/presence/bridges` | Bereichsgebundenes Bridge-Token erstellen | Zusätzlich `SYSTEM_ADMIN` |
| POST | `U/presence/bridges/:id/revoke` | Bridge widerrufen | Zusätzlich `SYSTEM_ADMIN` |
| GET | `B` | Aggregierte Anwesenheitszahlen lesen | Eigenes gültiges Presence-Bridge-Token |
| GET | `B/members/:memberId` | Anwesenheit eines Mitglieds lesen | Eigenes gültiges Bridge-Token mit Scope `MEMBERS` |

Normale Benutzer erhalten dadurch keine Verwaltungsrechte. Die vollständige
bisherige Authentifizierungs- und Berechtigungskette läuft vor den nativen
Eingabepipes und Domänenaufrufen. Authentifizierungsfehler bleiben deshalb vor
fachlichen Payloadfehlern sichtbar. Bekannte native Routen werden anhand der
von Fastify erkannten Routendeklaration autorisiert. So gelten dieselben Rechte
auch für kodierte statische URL-Teile wie `%75ser`, `%62ridges` oder
`%73ettings`. URLs und opaque Pfadparameter werden dabei nicht umgeschrieben.

Unbekannte Verwaltungsunterpfade und nicht unterstützte Methoden behalten den
bisherigen rohen Prefixvergleich und den anschließenden Fallback über den
Systemrouter. Am kanonischen Pfad ergibt das 401 ohne Sitzung, 403 ohne
Verwaltungsrecht und auch für einen Benutzerverwalter ohne `SYSTEM_ADMIN`
weiterhin 403 durch die nachfolgende Administratorgrenze. Ein Administrator
erhält für einen nicht vorhandenen Fachpfad erst danach 404.

## Listener und Aliase

Die folgenden Verwaltungsbasen gelten jeweils für die NFC- und Presence-Pfade
der Tabelle. Die verschachtelte Basis bewahrt ihre zusätzliche äußere
Administratorgrenze auch bei unbekannten Unterpfaden.

| Listener | Verwaltungsbasis | Zusätzliche Grenze |
| --- | --- | --- |
| Platform, Local, Emergency | `/api/system/user` | Bestehende Benutzerverwaltungsrechte |
| Local, Emergency | `/api/system/users` | Bestehender lokaler Pluralalias mit denselben Benutzerverwaltungsrechten |
| Platform, Local, Emergency | `/api/system/system/user` | Äußeres `SYSTEM_ADMIN` vor der Benutzerverwaltung |
| Platform | `/api/system/users` | Kein Verwaltungsalias; weiterhin 404 für Administratoren |
| Platform | `/api/bridge/presence` | Separater Bridge-Lesezugang |
| Local, Emergency | `/api/bridge/presence` | Nicht registriert; weiterhin 404, kein Aufruf des Bridge-Dienstes |

Die bisherige Groß-/Kleinschreibungs- und abschließende Slash-Toleranz bleibt
erhalten. Bekannte GET-Routen beantworten auch HEAD ohne Antwortbody. Die
listenerabhängigen Datenbankkontexte, der Browser-Origin-Schutz sowie die
serverseitige `Request-Id` mit identischem `X-Request-Id`-Alias bleiben
vorgeschaltet. Eine Clientkennung ersetzt die serverseitige Requestkennung
nicht. Fachantworten verwenden weiterhin `Cache-Control: no-store`.

Emergency bleibt als Backend erreichbar und behält die zuvor eingerichtete
Administrator-Anmeldung und begrenzte Reparaturverwaltung. Die sechs
schreibenden NFC-/Presence-Verwaltungsoperationen gehören nicht zu diesen
Ausnahmen: ihre Fach-POSTs werden auf allen drei Verwaltungsaliasen vor Auth,
Payloadprüfung und Domänendienst mit 405 gesperrt. Die zulässigen GET-/HEAD-
Verwaltungszugänge bleiben gemäß ihren bisherigen Rechten lesbar. Diese native
Migration erweitert weder den Notlauf-Fachbetrieb noch die Restorefreigabe.

## Gleiche Fachregeln und Domänendienste

`NfcManagementModule` und `LocalNfcManagementModule` verwenden über
`NfcManagementSource` dieselbe `nfcService`-Instanz wie der bestehende Modulport.
`PresenceManagementModule`, `LocalPresenceManagementModule` und
`PresenceBridgeModule` verwenden über `PresenceManagementSource` die bestehende
`presenceService`-Instanz. Die codebasierte Presence-Markierung verwendet
dieselbe `nfcService`-Instanz und den tatsächlich durch den gemeinsamen
Core-Eingang aufgelösten Actor. Account-ID, Rollen und Berechtigungen werden
nicht aus dem Requestbody übernommen.

Die Controller delegieren an diese Domänendienste und nicht an alte
Request-/Response-Handler. Es entstehen keine unabhängigen Fachschreiber,
Dienstzugänge oder neuen Datenbankschemas. Registrierung und Audit behalten
ihre gemeinsame Datenbanktransaktion. NFC-Normalisierung, Mitglieds- und
Accountbindung, aktive Taggrenze und idempotenter Widerruf bleiben in der
bestehenden Domäne. Mitglieds-, Tag- und Bridge-Referenzen bleiben opaque und
werden nicht zusätzlich auf UUIDs eingeschränkt.

Presence bewahrt die vorhandene Versionsprüfung über `expectedVersion`, den
Konflikt `PRESENCE_CONFLICT` und das bestehende Verhalten, bei erneutem gleichen
Nicht-`IN`-Status bereits vor der Versionsprüfung idempotent zu antworten.
Codeidentifizierung, Tagwiderruf und `lastUsedAt` verwenden unverändert die
bisherige NFC-Domäne. Das einstellbare Zeitfenster bleibt bei 5 bis 1.440
Minuten. Die schreibenden Erfolgsantworten bleiben HTTP 200. Widerrufsoperationen
ignorieren weiterhin den Requestbody; zusätzliche alte Bodyfelder erzeugen
keine neue Validierungsverweigerung.

NFC-Fachfehler behalten `{ code, message: code }`, Presence-/Bridge-Fachfehler
`{ code }` und ihre bisherigen Statuscodes. Ungültige Eingaben ergeben
`NFC_PAYLOAD_INVALID` beziehungsweise `PRESENCE_PAYLOAD_INVALID`.
Unbekannte Dienst-/Antwortfehler werden begrenzt mit 503 und
`NFC_SERVICE_UNAVAILABLE` beziehungsweise `PRESENCE_UNAVAILABLE` beantwortet.
Die vorgeschalteten Authfehler behalten ihre bestehenden Antwortformen.
Öffentliche Datumswerte werden an der JSON-Grenze als ISO-Zeichenfolgen
ausgegeben; nullable Werte bleiben nullable. Strikte Antwortschemas verweigern
zusätzliche private Felder. Rohcodes und Code-/Tokenhashes gehören weiterhin
nicht in öffentliche Metadatenantworten; ein neues Bridge-Token wird wie bisher
nur bei seiner Erstellung ausgegeben.

## Öffentliche Presence-Bridge

Die Bridge ist ein eigener, ausschließlich auf Platform registrierter
Lesezugang. Ihr Bearer ist ein bereichsgebundenes Presence-Bridge-Token; eine
Core-Sitzung ist dafür kein gültiger Ersatz. `COUNT` erlaubt nur aggregierte
Zahlen. `MEMBERS` erlaubt zusätzlich den Einzelstatus eines Mitglieds ohne
dessen Anzeigenamen. Der bisherige Tokenwiderruf, Ablauf und IP-bezogene
Rate-Limiter bleiben im bestehenden Domänendienst. Auch dessen bisheriger
Rate-Limit-Fehler `NFC_TRY_LATER` mit 429 bleibt erhalten.

Nur die zwei bekannten GET-/HEAD-Pfade erreichen den nativen Controller.
Andere Methoden sowie unbekannte Bridge-Unterpfade bleiben selbst ohne
gültiges Token bei 405, `Allow: GET` und
`{ code: 'PRESENCE_BRIDGE_READ_ONLY' }`. Diese begrenzte Eingangskontrolle
führt keine Fachoperation und keinen alten Routerdispatch aus. Der gemeinsame
Browser-Origin-Schutz gilt auch für die Bridge; sie erhält keine zusätzliche
Freigabe für fremde Browserursprünge.

## Gemeinsame Verträge und Abnahmegrenzen

`packages/contracts/src/nfc.ts` und `presence.ts` definieren Eingaben,
öffentliche Antworten und Fehler. Daraus entstehen die nativen Zod-DTOs,
Eingabe-/Antwortprüfung, die kanonischen OpenAPI-Operationen und die additiven
SDK-Methoden unter `nfc`, `presence` und `presenceBridge`. OpenAPI unterscheidet
Core-Bearer und `presenceBridgeAuth`. Die Bridge-SDK-Methoden verlangen ihr
Token ausdrücklich und verwenden nicht stillschweigend den Core-Sessiontoken.
Bestehende API-/SDK-Methoden und das Frontend behalten ihre Verträge.

`tests/native-nfc.test.ts`, `tests/native-presence.test.ts` und
`tests/nfc-presence-sdk.test.ts` enthalten die gezielten Vertrags-, Native- und
SDK-Prüfungen. `tests/fixtures/nfc-presence-native-acceptance.ts` ist in
`tests/full-core.integration.ts` eingebunden und prüft echte TCP-Listener,
Core-Authentifizierung und Datenbanktransaktionen. Dazu gehören die Alias-/
Auth-/Notlaufmatrix, kodierte URL-Bestandteile, ein durch echten Auditfehler
ausgelöster Registrierungsrollback, Presence-CAS, Codewiderruf und Scope-/
Tokenwiderruf der Bridge. Konkrete gemeinsame Ergebnisse gehören zum
gesonderten finalen Prüfprotokoll; diese Beschreibung behauptet keine neue
Gesamtprüfzahl.

Das aktuelle statische Inventar `docs/native-migration-inventory.json` erfasst
515 aktive TS-Quellen, 336 verbliebene Adapterdeklarationen in 56 Dateien und
70 native Deklarationen einschließlich Controller-Dekoratoren. Diese Zahlen
sind weder expandierte Endpointzahlen noch ein fachlicher Fertiggrad;
Router-Mounts, Aliase und dynamische Registrierung benötigen den zusätzlichen
Laufzeitvergleich. Frühere Inventare und Prüfzahlen bleiben ihrem damaligen
Checkpoint zugeordnet.

Benutzer-, Profil-, Rechte- und Authentifizierungsdomänen sowie Storage,
Installation, Backup und weitere Systemdomänen sind dadurch nicht vollständig
nativ migriert. Die allgemeine native Fachmigration, echte externe
Add-on-OS-Isolation, Dockerdaemon-/Windows-/Linux- und Control-Plane-
Betriebsabnahme sowie vollständige unterstützte App-/SDK-Releasekombinationen
bleiben offen. Die separat dokumentierte Restorefortsetzung wird hier nicht
neu abgenommen. Es gibt durch diesen Schritt keine Installation,
Veröffentlichung oder Produktionsfreigabe.
