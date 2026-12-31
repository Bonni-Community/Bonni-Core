# Kontor-Dokumentenqueue

Stand: 24. Dezember 2026. Interner Arbeitsstand, keine Veröffentlichung oder
Produktivinstallation. Produktname: Bonni Core.

| Bereich | Verantwortung |
| --- | --- |
| Core, `bonni-kontor-pdf-v1` | Dauerhafte Fortsetzung mit registriertem Kontor-Prozessor, Sitzungsprüfung, Mandantenbindung, Lease und Wiederaufnahme |
| KontorApp | Aktuelle Dokumentauswahl, private Freigabe, unveränderte Originale sowie genau ein kanonischer Belegentwurf einschließlich Archivierung und Audit |
| Capture, `bonni-capture-documents-v1` | Parseraufträge, eigene Outbox und Artefakte hinter der isolierten Verarbeitungsgrenze |

Der Core-Prozessor parst keine Dokumente. Capture erzeugt keine Kontor-Buchungen.
Der abschließende Kontor-Vorgang erzeugt einen Entwurf; eine finanzielle Buchung
bleibt ein separater bestehender Fachvorgang.

## Additiver Core-Vertrag

`backgroundPdfJobs.contractVersion` bleibt `bonni.pdf-jobs/v1`. Die bisherigen
Felder `enabled` und `run(input, work)` bleiben erhalten. Die dauerhafte
Fortsetzung wird über `features.registeredProcessors = bonni.pdf-registered/v1`
und folgende zusätzliche Methoden angeboten:

| Methode | Bedeutung |
| --- | --- |
| `registerProcessor(schema, { authorize, execute })` | Registriert den eigenen Prozessor; liefert eine idempotente asynchrone Abmeldung, die laufende Arbeit beendet und abwartet |
| `runRegistered(input, descriptor, { grantToken? })` | Speichert einen versionsgebundenen Deskriptor und wartet auf die kanonische Ergebnisreferenz |
| `resume(taskId, { grantToken? })` | Bindet einen eigenen bestehenden Auftrag an die frisch überprüfte Sitzung und gegebenenfalls neue Freigabe |
| `invokeDocuments(operation, input)` | Bestehender optionaler Core-Adapter für die deklarierte Capture-Schnittstelle |

Prozessoraufrufe erhalten `{ signal, authorize, actor, grantToken }`. Die
Freigabe bleibt ausschließlich im Arbeitsspeicher. Sie wird weder in
Deskriptoren noch in SQL oder Redis gespeichert. Ein ursprünglicher Auftrag mit
privater Freigabe wartet nach deren Verlust auf neue Autorisierung. Gespeicherte
Sitzungsdaten und Deskriptoren sind verschlüsselt; gespeicherte Rollen dienen
nicht als Autorisierung. Redis enthält ausschließlich technische Auftrags- und
Korrelationsreferenzen. SQL ist die Quelle für Rekonstruktion und Ergebnisstatus.

Gleiche Auftragsidentität mit anderem Deskriptor ergibt einen Konflikt.
Feste Fehlercodes ersetzen Rohmeldungen im Redis-Auftrag. Ausgelaufene Leases
dürfen keinen Commit autorisieren.

## Autorisierung und Wiederholung

Vor Annahme, Originalzugriff, Capture-Ergebnisübernahme und Kontor-Commit werden
Sitzung, Berechtigungen, Mandant und erforderliche Freigabe erneut geprüft.
Capture bindet die private Core-Fortsetzungsprüfung an seinen überprüften
Modulaufruf. Ein öffentliches HTTP-Feld kann diese Bindung nicht herstellen.

Kontors Deskriptor bindet Reihenfolge, Ordner, Dokumentreferenzen, MIME-Typen und
Prüfsummen. Der Autorisierungshook prüft aktuelle Metadaten; die tatsächlichen
Originalbytes werden vor Capture und nochmals innerhalb der abschließenden
Serializable-Transaktion geprüft. Belegentwurf, Archivierung und Audit werden
zusammen gespeichert. Eine Wiederholung nach bereits erfolgtem Commit
verwendet dessen kanonischen Beleg.

Die deklarierte Capture-Verbindung kann mit `permissionAnyOf` bereits deklarierte
Assistenten- und Verwaltungsrechte als Alternativen nennen. Die gewählte
Berechtigung wird weiterhin gebunden und von Capture frisch geprüft.
Bestehende Deklarationen mit nur `permission` behalten ihre Bedeutung.

## Kompatibilität und Betrieb

Kontors bestehende Batch-URL, Request- und Response-Felder und der direkte
Verarbeitungspfad bei deaktivierter Queue bleiben erhalten. Ein aktivierter
Queue-Pfad verlangt die neue Fähigkeit und den Capture-Adapter. Frontenddateien
werden durch diese Anbindung nicht verändert.

Die additive Migration
`apps/backend/ops/migrations/20261224-registered-pdf-workflows.sql` muss vor dem
Start des neuen Queue-Pfads ausgeführt werden. Sie ergänzt ausschließlich
nullable Felder und eine Revision mit Standardwert; bestehende Jobs bleiben
lesbar. Das DDL-Lockbudget beträgt eine Sekunde. Nach einem Lock-Timeout wird
die Migration später erneut ausgeführt. Vorhandene Tabellenrechte bleiben erhalten.

Die echten PostgreSQL-/Redis-Prüfungen ersetzen nicht die separate Betriebsabnahme
von Container, Unix-Socket, Control Plane und Agent auf dem Linux-Zielsystem.
Konkrete Prüfergebnisse und Grenzen stehen im Arbeitsstandsbericht.

## Wiederholbare Abnahme

Im Core-Checkout wird die eigenständige PostgreSQL-/Redis-Abnahme mit
`BONNI_TEST_REDIS_BINARY=/pfad/redis-server node tools/test-registered-pdf-queue.ts`
gestartet. Der Runner verwendet eine separat signierte, wegwerfbare Testlaufzeit.

Im Capture-Checkout benötigt
`npm --prefix backend run test:queue:integration -- connected` die absoluten
Umgebungsvariablen `CAPTURE_TEST_CORE_ROOT`, `CAPTURE_TEST_KONTOR_ROOT` und
`CAPTURE_TEST_REDIS_SERVER`. Ohne `connected` prüft derselbe Befehl die
eigenständige Capture-Queue. Fehlende erforderliche Dienste ergeben keinen
stillen erfolgreichen Skip. Diese Läufe verwenden ausschließlich neue
temporäre Testdatenbanken.
