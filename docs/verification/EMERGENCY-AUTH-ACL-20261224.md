# Notlauf: getrennter technischer Auth-Datenbankzugang

Stand: 24. Dezember 2026. Gezielte finale Abnahme einschließlich zentralem Prisma-Gate und Referenz-URL-Gegenproben: **16/16 bestanden, 0 übersprungen**, Exit 0, etwa 4,57 Sekunden. Zusätzlich **15/15 bestehende Mirror-/Schema-Domain-Fälle**, Exit 0. Protokoll der gezielten Abnahme: [emergency-auth-acl.log](weiterbau-20261224/final-system/emergency-auth-acl.log).

## Grenze

`platform/auth/emergency-admin/emergency-auth-context.ts` hält den ausschließlich serverseitig gesetzten Notlaufkontext. `emergency-auth-store.ts` bindet Auth-Anfragen an einen gesonderten PrismaPg-Client mit höchstens zwei Poolverbindungen. Normale Auth-Anfragen behalten den bisherigen Core-Client. Der Notlauf übernimmt niemals die fachlichen DB-URLs als Authwriter-Ersatz.

Die explizite Konfiguration heißt `BONNI_EMERGENCY_AUTH_DATABASE_URL` **oder** `BONNI_EMERGENCY_AUTH_DATABASE_URL_FILE`. Beides zusammen wird abgewiesen. Die Datei muss absolut adressiert, regulär, einfach verlinkt, privat (0600), höchstens 8 KiB groß und dem Prozessbenutzer oder root zugeordnet sein. Zielhost, Port, Datenbank und Core-Schema müssen zum aktuell autoritativen Core-Schreibziel passen; URLoptionen dürfen kein alternatives Ziel oder `SET ROLE` einschleusen. Die Rolle muss vom normalen Core-Benutzer verschieden sein. TLS-Anforderungen des normalen Ziels bleiben erhalten.

Diese Prüfung gilt für die normale Referenz-URL ebenso wie für die Auth-URL. Beide weisen Ziel-/Identitätsaliase wie `host`, `port`, `user` und `password`, mehrdeutige SSL-Parameter sowie doppelte `schema`- oder `sslmode`-Parameter ab. Damit können die vom pg-Parser bevorzugten Queryparameter keinen abweichenden Host, Benutzer oder TLS-Modus hinter einer scheinbar gleichen URL-Autorität verbergen. Die tatsächlich verwendete Referenzoption `options=-c default_transaction_read_only=on` bleibt erlaubt; Optionen für einen Rollen- oder Suchpfadwechsel bleiben gesperrt. Echte PostgreSQL-Provisioniergegenproben bestätigen für Host-/Port-/User-Aliase den Abbruch vor Rollenerstellung und für die gültige Read-only-Referenz den weiterhin erfolgreichen Aufruf.

Ohne gebundenen Authwriter erlaubt der Proxy ausschließlich festgelegte Leseoperationen auf den Authmodellen gegen den autoritativen Core-Client. Bereits zuvor erfasste Delegates und Methoden lösen ihren Client erst beim Aufruf auf. Ungebundene Schreiboperationen, Transaktionen und RawSQL werden abgewiesen. Damit bleiben bisherige Auth-/Diagnose-Lesezugriffe ohne neuen Writer verfügbar. Die normale lokale Datenbank ist kein MFA-Ersatz.

## Tatsächliche Berechtigungen

Der gemeinsame Installer-/Prüfport steht in `scripts/auth/emergency-auth-database.mjs`. `provisionEmergencyAuthRole({client, authenticationUrl, authoritativeUrl})` benötigt einen ausdrücklich privilegierten Setupclient und ändert ausschließlich die dedizierte Rolle. Vor COMMIT werden deren effektive Rechte unter derselben Transaktion als diese Rolle geprüft. Eine vorhandene, nicht vom Port markierte Rolle wird nicht übernommen; unzulässige Altgrants werden nicht stillschweigend entfernt. Ein Fehler rollt die Einrichtung zurück.

Die Rolle besitzt keine Superuser-, CREATEDB-, CREATEROLE-, Replikations-, BYPASSRLS-, Mitgliedschafts-, persistenten CREATE-/Owner- oder Vergaberechte. Fremde Tabellen, Sequenzen und ausführbare benutzerdefinierte SECURITY-DEFINER-Funktionen werden in die Gegenprüfung einbezogen. Eine katalogbasierte Prüfung weist auch neue Rechtearten wie PostgreSQL-17+-MAINTAIN ab; MAINTAIN und WITH GRANT OPTION sind auf der echten PostgreSQL-18-Instanz gegengeprüft. Vor und nach jeder negativen Rechteprobe wird der gültige Zustand separat bestätigt. Nur die benötigten Core-Auth-/Identitäts-Metadatentabellen erhalten SELECT. Die Schreibrechte sind Spaltenrechte:

| Tabelle | Technische Änderung |
| --- | --- |
| Account | ausschließlich `lastLoginAt` |
| Session | Auth-INSERT; ausschließlich `endedAt` ändern |
| SecurityTwoFactorChallenge | Challenge-INSERT; Status, Versuche, Methode, Bestätigung, Verbrauch, technischer Änderungszeitpunkt |
| SecurityTwoFactorCredential | akzeptierter TOTP-Zähler, letzter Gebrauch, technischer Änderungszeitpunkt |
| SecurityTwoFactorRecoveryCode | ausschließlich `usedAt` |
| SecurityTwoFactorLockout | Lockout-INSERT; Fehlerzähler und Sperr-/Erfolgszeitpunkte |
| SecurityTwoFactorAuditLog / SecurityLog | ausschließlich INSERT |

Passwörter, Kontosperren, Credential-Revisionen, Provider-/Enrollmentbindung, Rollen, Fachzustände und vorhandene Sessiontoken sind damit nicht schreibbar. Die Rolle erhält kein DELETE.

Vorhandenes `PUBLIC TEMP` bleibt bewusst unverändert. PostgreSQL-Temporärobjekte sind kein Fachschreibrecht. Der Versuch mit einer temporären Tabelle namens `Account` verändert den durchgängig schemaqualifizierten Zugriff auf `core."Account"` nicht. Es gibt keinen öffentlichen allgemeinen SQL-Port. Die Prüfung verspricht keine neue globale Datenbank- oder Betriebssystemisolation.

## Betriebsanbindung

Compose behält alle drei schreibgeschützten fachlichen Basis-URLs und erhält ausschließlich optionale separate Auth-Konfiguration sowie einen schreibgeschützten privaten Secretmount. Der lokale Emergency-Spawn reicht diese beiden Variablen ausdrücklich separat durch. Unraid legt eine private Datei für UID 1002 an und provisioniert nach dem vorhandenen vollständigen Core-Schema die gesonderte Rolle `bonni_emergency_auth`. Bestehende Passwörter werden nicht automatisch ersetzt. Ein Einrichtungsfehler protokolliert nur einen festen Code und lässt neue Notlaufanmeldungen geschlossen; bestehende lesende Betriebsfunktionen werden weiter gestartet. Keine PUBLIC-Grants werden geändert.

Der reduzierte Server beendet nach HTTP-Drain zusätzlich Prisma-Client und Pool dieses Authzugangs. Die neuen Deploymentskripte wurden syntaktisch geprüft, aber keine produktive Installation, Docker-/Unraid-Aktivierung oder Veröffentlichung wurde ausgeführt.

## Prüfung

`node --import tsx tools/test-emergency-auth-acl.ts` verwendet eine begrenzte Wegwerf-PostgreSQL-Instanz und installiert das tatsächliche vollständige aktuelle Core-Prismaschema mit `db push --skip-generate`. Es wird kein Produktclient generiert und kein Integritywrapper verwendet. Neun PG-Fälle prüfen echte PostgreSQL-ACLs und echte PrismaPg-Transaktionen, erfolgreiche Session-/MFA-Änderungen, verbotene Fach-/Rechteänderungen, verbreiterte effektive Rechte, unverändertes PUBLIC TEMP und transaktionalen Provisionierabbruch sowie das zentrale generische Prisma-Gate und die Referenz-Zielaliasgrenze. Sieben zusätzliche Fälle prüfen URL-/Secretgrenzen einschließlich Referenz- und TLS-Mehrdeutigkeiten, die private ALS, die tatsächliche aus der Produktquelle geladene Authproxyfunktion, Rawquery-Grenzen und die tatsächlichen zentralen Prisma-Funktionen vor I/O. Die vollständige HTTP-/Login-/MFA-Gesamtabnahme wird separat durch die Root-Integration geführt.

Ein früherer Lauf meldete trotz 16 bestandener Einzelfälle eine fehlgeschlagene Dateibeendigung ohne Stack. Die Ursache ist unbekannt; der Lauf wird nicht als bestanden gewertet und sein [Fehlerlog](weiterbau-20261224/final-system/emergency-auth-acl-teardown-failure.log) bleibt erhalten. Der isolierte PG-Einzellauf, ein zusätzlicher Trace-Lauf und der abschließende reguläre Gesamtlauf waren anschließend grün. Der Cleanup prüft nun streng, dass alle Prisma-/pg-Clients und Pools erfolgreich geschlossen wurden; der Trace bestätigte den abgeschlossenen Cleanup und Prozess-Exit 0. Es wurde kein Exitcode überschrieben und keine fehlgeschlagene Ressourcenbeendigung als Erfolg behandelt.

## Zentrales Prisma-Gate

`core/database/emergency-database-access.ts` schützt die bestehenden Core-Clients und direkten Local-/Target-Clients dynamisch bei der Operation. Vorher erfasste Delegates und noch nicht ausgeführte Schreib-PrismaPromises erhalten dadurch keine Notlaufausnahme. Festgelegte Modell-Leseoperationen bleiben verfügbar; unbekannte Operationen, generische Writes, Rawexecute und JSON-Replay werden mit 405 abgewiesen. Mirror-Scheduling/-Drain und die schreibende Recovered-/JSON-Markierung werden aus diesem privaten Kontext nicht gestartet.

Read-only-Callbacktransaktionen setzen vor dem Callback tatsächlich `SET TRANSACTION READ ONLY` und erhalten einen geschützten TX-Client. Arraytransaktionen akzeptieren ausschließlich intern bekannte echte Read-PrismaPromises desselben Clients. Fremde Promises, selbst deklarierte Symboltags und gemischte Clients werden abgewiesen. Rawqueries laufen ausschließlich in dieser Read-only-Transaktion; ihre Grenze erlaubt nur eine Lesestatementform und sperrt Transaktionskontrolle, Mehrfachstatements sowie `set_config`. Die Datenbank selbst blockiert beispielsweise schreibende CTEs und aufgerufene Schreibfunktionen; der öffentliche Fehler bleibt 405. Auch vor dem Notlauf erfasste Rawquery-PrismaPromises werden beim späteren Notlauf-Await in eine geschützte Transaktion gebunden.

Die echte PG-Gegenprobe bestätigt normale Callback- und Arraytransaktionen mit weiterhin erlaubten normalen Writes, dynamische Notlaufsperren und `transaction_read_only=on` für Callback-, Array- und einzelne Rawquery-Lesepfade. Ein schreibender CTE und eine schreibende SQL-Funktion hinterlassen keine Fachzeilen. Zusätzlich blieb die bestehende Mirror-/Domain-Abnahme mit 15 Fällen grün. Der explizite reduzierte Serverentrypoint kapselt auch dynamische Imports, Startupprüfungen und Timer in den privaten Kontext. Sein Shutdown kann die eigenen Rohclients weiterhin schließen; der gesonderte, spaltenbeschränkte Authclient bleibt unabhängig.

Das Gate ist eine Grenze der Core-eigenen APIs. Es behauptet keine Isolation beliebigen fremden JavaScript-Codes, der selbst neue Datenbankclients oder Betriebssystemzugriffe erzeugen könnte.
