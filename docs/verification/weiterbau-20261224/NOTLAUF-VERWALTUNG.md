# Notlauf: administrative Anmeldung und begrenzte Verwaltung

Lokale Schlussabnahme: 25. Dezember 2026, Weiterbau ab Core `80aa9f4`.
Build, Typcheck sowie gezielte und gemeinsame HTTP-/Browser-/PG-Prüfungen
bestehen im unten abgegrenzten Umfang. Dieses Dokument erteilt keine
Installations-, Produktions- oder Veröffentlichungsfreigabe.

## Ausdrücklicher Auftrag und Grenze

Mario hat den bisherigen pauschalen Notlauf-Schreibschutz präzisiert: Das
Backend soll erreichbar bleiben und eine **neue Systemadministrator-Anmeldung
sowie gesicherte Verwaltung** erlauben. Normale Apps, Fachänderungen und
Buchungen bleiben bis zur gesicherten Umschaltung gesperrt.

Der Emergency-Listener setzt vor Guard und Authentifizierung einen privaten
Core-Kontext. Body, Header, Query, ein normales Local-Backend oder ein
selbstbehaupteter Adminmarker können diesen Kontext nicht erzeugen. Die
vorhandenen Auth- und Verwaltungsverträge werden weiterverwendet; es entsteht
kein unabhängiger Offline-Admin, Ersatzpasswort oder MFA-Bypass.

## Getrennte Datenbankautorität

Die normalen Emergency-Verbindungen bleiben read-only. Der eng gebundene
Authentifizierungspfad verwendet einen getrennt provisionierten Authwriter
auf **demselben aktuell maßgeblichen Core-Ziel**. Host, Port, Datenbank, Schema
und TLS-Anforderung müssen passen; Nutzer und Passwort sind getrennt. Es gibt
keinen stillen Wechsel auf eine lokale Kopie oder einen allgemeinen Fachwriter.

| Datenbereich | Zulässige Authwirkung |
| --- | --- |
| Account | Ausschließlich `lastLoginAt`, parametrisiert mit aktiver Account-/Revision-/Recovery-CAS; kein allgemeines Account-Update |
| Session | Notwendige Sitzung anlegen; eigene Sitzung beenden; kein Ändern vorhandener Tokenhashes und kein Löschen |
| LOGIN-Challenge | Anlegen, Fehlversuche, Verifikation und Einmalverbrauch nach bestehenden MFA-Regeln |
| Bestehendes TOTP-/Recoverymaterial | Replaycounter/letzte Nutzung beziehungsweise einmaliges `usedAt`; keine Schlüssel-, Bindungs- oder Enrollmentänderung |
| MFA-Lockout und Diagnose | Bestehende Zähler-/Sperrregeln sowie append-only MFA-/Login-Diagnose |
| Rollen, Rechte, Profile, Geräte, Fach-/Appdaten, Schema | Keine schreibende Authberechtigung |

Die Laufzeit prüft effektive Rechte einschließlich Spaltengrants,
Mitgliedschaften, Eigentum, Schema-/Datenbank-CREATE und Definer-Funktionen.
Breitere Rechte sind ein Fehler. Der Helper führt weder bei einer HTTP-Anfrage
eine Rollenreparatur aus noch lockert er PUBLIC-/TEMP-Rechte.

Die explizite Provisionierung erfolgt über
`apps/backend/scripts/auth/emergency-auth-database.mjs` und
`provisionEmergencyAuthRole({client, authenticationUrl, authoritativeUrl})`.
Der Installer benötigt einen berechtigten Wartungsclient; der laufende
Authwriter erhält diese Autorität nicht. Die Transaktion hat eine Sekunde
Lockbudget. Bereits bestehende Rollen werden ausschließlich mit dem Marker
`bonni.emergency-auth-role/v1` und passender Sicherheitskonfiguration akzeptiert;
unbekannte Rollen werden nicht übernommen.

Die Runtime unterstützt `BONNI_EMERGENCY_AUTH_DATABASE_URL` **oder**
`BONNI_EMERGENCY_AUTH_DATABASE_URL_FILE`, niemals beides. Für den Dateieingang
gelten absoluter Pfad, private reguläre Datei, keine Symlink-/Hardlinkumleitung,
Besitzer Prozess-UID oder root und höchstens 8 KiB. Eine Datei mit Modus 0600
ist vorgesehen. Geheimnisse gehören weder in diese Dokumentation noch in
Prüfprotokolle. Compose bindet die optionale Secretdatei read-only ein;
der Unraid-Installer besitzt den gezielten Rollen-/Dateiprovisionierungspfad.
Diese vorhandene Verdrahtung ist noch keine Abnahme einer realen Installation.

Fehlender oder ungeeigneter Authwriter verweigert neue Anmeldung geschlossen.
Auth-Status und erlaubte bestehende Lesezugriffe bleiben ohne Writerkonfiguration
erreichbar. Ist die maßgebliche Core-Datenbank nicht lesbar, entsteht daraus
keine neue authentifizierte Sitzung.

## Anmeldung, MFA und Sitzungsscope

Beide vorhandenen Basen `/api/auth` und `/api/identity/auth` bleiben erhalten:

| Methode | Suffix | Notlaufvertrag |
| --- | --- | --- |
| POST | `/login` | Vorhandener Passwortnachweis; tatsächliche aktive `SYSTEM_ADMIN`-Autorität vor Challenge und erneut in der abschließenden Sessiontransaktion; SERVICE/TERMINAL ausgeschlossen |
| POST | `/login/2fa` | Bestehende MFA mit Provider-/Revision-/Recoverybindung, Ablauf, Limits, Replayabwehr und Einmalverbrauch |
| POST | `/logout`, `/heartbeat` | Bestehende Sitzungsschritte über den begrenzten Authpfad |
| GET/HEAD | `/status`, `/me`, `/shell` | Bestehende Leseverträge; kein notwendiger Authwriter für GET/HEAD |

Ein neuer Notlauf-Login benutzt Passwort und vorhandene MFA. NFC wird hier
kontrolliert abgelehnt, weil der bestehende Locator zusätzliche Tag-/Audit-
Schreibwirkungen besitzt. Normales NFC-Verhalten außerhalb Notlauf bleibt
erhalten. Kein Refresh-Endpunkt wird neu gemountet; `POST /shell`, eigene
Passwort-/Profiländerung, Member-Area-Schreiben und MFA-Einrichtung/-Abschaltung
bleiben gesperrt.

LOGIN-Challenges aus Notlauf tragen `CORE.EMERGENCY_ADMIN_LOGIN`; normale neue
Challenges `CORE.LOGIN`. Die beiden Listener können die jeweils fremde
Challenge nicht verifizieren oder konsumieren. Noch nicht abgelaufene alte
normale LOGIN-Challenges mit NULL-Scope bleiben ausschließlich im normalen
Login nutzbar; Ablauf, Provider, Revision und CAS werden dadurch nicht gelockert.
Ein fehlender gebundener externer MFA-Provider bleibt ein Fehler. Inkonsistente
Legacy-Enrollmentdaten werden im Notlauf nicht automatisch übernommen,
repariert oder als Beweis für fehlende MFA behandelt.

Neue Notlauf-JWTs besitzen die feste Audience `bonni.emergency-admin/v1` und
einen mittels Node-HKDF-SHA-256 abgeleiteten 32-Byte-Schlüssel mit fester
Domäne `bonni.emergency-admin.jwt/v1`. Die normale Signatur bleibt unverändert.
Alle vorhandenen Core-Tokenparser teilen diese Prüfung: Nur der private
Emergency-Kontext kann die feste Emergency-Signatur/Audience annehmen. Ein
mit dem normalen Schlüssel signierter behaupteter Emergency-Token wird auch
dort verworfen. Ein alter Normalverifier, der Audience ignoriert, kann die
getrennte neue Signatur ebenfalls nicht prüfen.

Gültige bestehende audiencefreie Sitzungen behalten ihre bisherigen
Leserechte. Bei `me`/`shell` wird die enge Legacy-Lesefreigabe ausschließlich
aus erneut verifiziertem Token, vorhandener verifizierter Requestidentität,
Sitzungsbindung und Tokenhash abgeleitet. Ein Member wird dabei nicht zum
Admin. Neue Emergency-Sitzungen bleiben adminpflichtig und werden nach
Adminentzug nicht durch diesen Legacyweg weiter akzeptiert. Sessionwiderruf,
Accountdeaktivierung und Credentialrevision bleiben wirksam.

Notlauf-Shell und Leseantworten führen keine Bootstraprechte-Reparatur,
Enrollment-Reparatur, Browsergeräteanlage oder Member-/App-Service-Aufrufe
aus. Fach-Appnavigation wird nicht geöffnet. Die Schnittstellenform des
Frontends bleibt erhalten; keine Frontendänderung ist Teil dieser Runde.

## Sichere Verwaltungsmenge

Neben bisherigen GET-/HEAD-/Status-/Assetverträgen und OPTIONS sind nur diese
bestehenden Verwaltungs-POSTs erlaubt. Sie durchlaufen zusätzlich vollständiges
`requireAuth` und frisches `SYSTEM_ADMIN`; der Methodenguard selbst verleiht
keine Benutzerautorität.

| Aktion | Bestehende URL und enges Alias |
| --- | --- |
| Technischer Diagnoseeintrag | `/api/system/diagnostics/test`, `/api/system/system/diagnostics/test` |
| PostgreSQL-Ping | `/api/system/system/database/ping`, `/api/system/system/system/database/ping` |
| Bestehendes Backup validieren | `/api/system/backup/:id/validate`, `/api/system/system/backup/:id/validate` |
| Beleggebundener Programmrollback | `/api/system/update-center/deployment-lifecycle/rollback`, `/api/system/system/update-center/deployment-lifecycle/rollback` |

Groß-/Kleinschreibung und abschließender Slash bleiben verträglich. Prozent-
oder Doppelpfade sowie Methoden-/Authmarker im Header öffnen keine zusätzliche
Aktion. Alle übrigen Schreibmethoden bleiben `405 EMERGENCY_BACKEND_READ_ONLY`,
insbesondere Identitäten, Benutzer, Fachbuchungen, Modul-Lifecycle, DB-Ziele,
Routing, Full-Sync, Replay, `notlauf/end`, Updateinstallation, Hold-Finalisierung,
Backup-Dateischreiben und Datenbankrestore.

Die bisherigen verdeckten Schreibeffekte lesender Verwaltungsaufrufe entfallen
im Notlauf: Datenbankstatus wendet gespeichertes Routing nicht an; erfolgreicher
Ping markiert keine Fachqueue als wiederherstellbar. Lifecycle-/Monitoringlesen
finalisiert keinen abgelaufenen Hold und rekonstruiert keinen Rollbackintent.
Auch allgemeine Datenbankleser dürfen keine Mirror-/JSON-Recovery-Schreibarbeit
auslösen. Die Basis-Fachschreibfassade bleibt geschlossen.

## Ausschließlich Local-Source-Programmrollback

`assertEmergencyRollbackRuntime` prüft den vorhandenen lokalen Supervisor
statt einer neuen ungebundenen Inbox: frischer Heartbeat, gleiche Instanz,
streng gebundener Loopback-Monitor, begrenzte `/health`-Antwort ohne Redirect,
anschließend erneut Heartbeat, reale vorhandene beschreibbare Control-/Inbox-
Verzeichnisse und Backupziel. Ein gewechselter Empfänger führt zu 409,
fehlender Empfänger oder Mount zu 503.

Der bestehende `{holdId,generation}`-Vertrag, Lifecyclelock, Active-/Paketbeleg,
geschützter Hold, SafetyBackup und dessen Validierung sowie Staging-/CAS-/
Queueauftrag bleiben maßgeblich. Die tatsächliche Ausführung verwendet die
bisherigen Stop-/Fencing-Regeln des Supervisors. HTTP-Annahme, nachgewiesener
Writerstopp und abgeschlossener Datenrestore sind verschiedene Belege.
Die gezielte Reparaturfixture ersetzt ausschließlich die bestehende
SafetyBackup-Funktion, weil der Testbestand kein `pg_dump` enthält. Sie ist
kein Nachweis eines echten Datendumps oder Restores; die produktive zwingende
SafetyBackup-Erstellung und -Validierung bleiben unverändert erforderlich.

Docker-/Unraid-Notlauf erhält dadurch weder einen neuen RW-Produktionsroot
noch eine erfundene Runner-Inbox. Datenbankrestore und Docker-Programmrollback
sind hier nicht freigegeben. Der vollständige Restore-/Clone-/Cutoverabschluss
einschließlich separater Appdatenbanken und dauerhafter Generationrotation
bleibt in `RESTORE-RESTLUECKEN.md` offen; Stüberl-V2 bleibt
`generationReady=false`.

## Abnahme vom 25. Dezember 2026

| Belegt | Aussagegrenze |
| --- | --- |
| Native Identitäten 42/42 | Gezielte Native-/HTTP-/Domänenfälle einschließlich tatsächlicher Alias-/Authmatrix, Schreibbarriere und Antwortredaktion |
| Identitäts-SDK 7/7 | Gemeinsame DTOs, Eingabeprüfung vor Netzwerk und OpenAPI-/Headerverträge |
| Entry-Containment 10 neue + 3 bestehende Fälle | Reale Pfad-/Dateisystem-/Loadergrenzen; keine allgemeine Provenienz-/OS-Isolation |
| Authrollen-/ACL-Abnahme 16/16, ohne Skips | Neun echte PostgreSQL-Fälle und sieben weitere Prüfungen; notwendige Authwrites und negative Autoritäts-/Fach-/DDL-Proben |
| Echte Notlaufabnahme 13/13 | Signierter echter Emergency-Prozess mit read-only Basis, maßgeblichem Core und unerreichbarer lokaler DB; eingeschlossen sind unverändertes Browserlogin und Control Center |
| Vollbuild und Workspace-Typecheck | Bestanden |
| Core-Tests | 556 Fälle: 555 bestanden, ein bestehender Unix-Socket-Skip, null Fehler |
| Mirror / Frontend | 15/15 und 337/337 bestanden |
| Vollständige Integration | 70 Backendregressionen, 131 HTTP-/Browser-Schritte, 65 Rechte-/Integrationschecks und die 13 echten Notlaufchecks bestanden; Opsmigrationen erfolgreich |
| Finance-Migration / lokaler Upgradeplan | 12/12 und 27/27 bestanden |
| Dateierhalt | Alle 418 Frontenddateien und 1.727 Originalreferenzdateien bytegleich gegenüber `80aa9f4`; Prisma-Schema und Lockdatei unverändert |
| Isolierter finaler Typaudit | Exit 0: 570 explizite `any`, vollständige TS-Quellabdeckung, `fullyTyped=false`; null konfigurierte und null Diagnosen beim vollständigen Backend-TS-Check |

`tests/emergency-auth.test.ts` und `tests/emergency-admin.integration.ts`
prüfen Schlüssel-/Audience-Trennung, echte maßgebliche Core-DB mit read-only
Basis, unerreichbare lokale DB, MFA, Recoverycode, Scope, SQLtrigger-Rollback,
Widerruf, Legacy-Member-Lesen und fehlenden Authwriter. Die Browserabnahme
meldet ohne Frontendänderung am echten signierten Notlaufbackend an und öffnet
das Control Center einschließlich bestehender Navigation. Der gemeinsame
Einstieg bleibt `npm run test:integration` über den vorhandenen signierten
Wegwerf-Integrationswrapper. Finale Belege liegen in `final-system` und
`final-unit`; `final-system/emergency-admin-result.json` enthält die 13
tatsächlichen Notlaufchecks. `preservation.json` weist den Dateierhalt und die
unverändert offenen historischen Herkunfts-/Syncgates nach.

Das aktuelle Inventar zählt 514 TS-Quellen, 347 Adapterdeklarationen in 58
Dateien und 54 native Deklarationen. Diese statischen Deklarationen sind keine
expandierte Endpoint-Paritätszählung. Die lokale Abnahme ist keine vollständige
native Fachmigration und keine Betriebsfreigabe. Datenbankrestore,
Docker-Programmrollback, allgemeine verifizierte Add-on-Herkunft/OS-Isolation,
Restore-Completion und Linux-/Control-Plane-Abnahme bleiben offen.

Quellen: `platform/auth/{routes/auth.routes,emergency-admin/*,token/*}.ts`,
`platform/security/{identity/services/token,two-factor/services/two-factor.service}.ts`,
`scripts/auth/emergency-auth-database.mjs`,
`scripts/runtime/emergency-read-only-guard.mjs`,
`system/routes/create-system-app.ts`, die vorhandenen Config-/Backup-/Update-
Services und `system/routes/control-api/update-center/emergency-rollback-runtime.ts`.
Core-Quellpfade beziehen sich auf `apps/backend/src`, Skriptpfade auf
`apps/backend`. Ergänzende Reparaturdetails: `EMERGENCY-REPAIR-20261224.md`.
