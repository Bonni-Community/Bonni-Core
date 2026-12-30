# Gemeinsame Zustellung der PDF-Aufträge

Stand: 24. Dezember 2026, ab Queue-Checkpoint `a9cd85f`. Interner Arbeitsstand,
keine Veröffentlichung oder Produktivinstallation.

Core verwendet dasselbe unveränderte `@bonni/outbox` 0.1.0 wie Capture. Paket,
Herkunft und SHA-256-Nachweis liegen unter `vendor/outbox`. Das Paket ist lokal
versioniert und wurde nicht als bereits veröffentlicht ausgegeben.

Core speichert `BackgroundPdfTask` und seinen Versandauftrag in
`core.outbox_events` in derselben Transaktion. Der eindeutige Schlüssel besteht
aus Quellmodul, Kanal und Idempotenzschlüssel; der Inhaltsnachweis bindet die
unveränderlichen Taskdaten. Neue Freigaben ändern diese Eventidentität nicht.
Der Fremdschlüssel erhält das Löschverhalten des Tasks und Accounts. Fremde Apps
erhalten keine Core-Datenrechte. Capture behält seine eigene Outbox. Dies ist
keine zentrale App-Finanz-Outbox. Die inzwischen implementierte Anbindung des
Core-Finanzhops an dieselbe Engine ist separat in `finance-outbox.md` beschrieben
und im dort begrenzten Forderungs-/Transportumfang lokal abgenommen, ebenso
Re-Prisma-Push-/Ledger-Skip-Probe und Gesamtintegration. Nachweise stehen unter
`docs/verification/finance-transport-20261224`. Der bestehende Mirror-Capture-
Übergang und der vollständige Drain alter Core-Empfänger bleiben Betriebsgates.

Die gemeinsame Engine verwendet eine Zwei-Minuten-Lease und exponentiellen
Backoff von einer bis höchstens 60 Sekunden. Transportversuche verbrauchen keine
PDF-Bearbeitungsversuche. Zustellung nach BullMQ bedeutet nicht fertiges PDF.
Nach Redis-Verlust wird dasselbe Event wieder aktiviert; nur `DELIVERED` wird
per CAS zurückgesetzt, niemals eine aktive Lease oder ein Retry-Zeitplan.

Die Rekonstruktion rotiert durch Seiten von höchstens 100 Task-IDs. Jede
Reparaturtransaktion hat eine Sekunde Budget. Registrierte Prozessoren können
nach Neustart fortgesetzt werden; alte Callbacks nur, solange sie tatsächlich
im Modul leben. Der Standalone-Aufruf `drain(ids)` erhält seine Auswahl auch
bei konkurrierenden Aufrufen und mehr als 100 anderen offenen Events.

Der Monitor startet unabhängig vom ersten SQL-Scan. Alle 30 Sekunden prüft er
den Bestand und warnt bei einem ältesten offenen Event über fünf Minuten.
Ausfall und Wiederherstellung werden gemeldet. Winston erhält feste Codes und
numerische Aggregate. Redis enthält weiterhin nur technische Referenzen;
Dokumentdaten, Sitzungen und Grants gelangen weder in die Outbox noch nach Redis.
Beim Stop werden begonnene Zustellung, SQL-Arbeit und Überwachung abgewartet.
Der zusätzliche Core-Polltimer entfällt. App-Verträge und Frontend bleiben erhalten.

`20261224-core-pdf-outbox.sql` ergänzt nur die neue Core-Tabelle, Indizes und
Rechte mit einer Sekunde DDL-Lockbudget. Alte Taskzeilen und Inserts bleiben
gültig. Die Migration startet keine Verarbeitung; Altbestand wird später in
begrenzten Seiten übernommen.

Abnahme im Core: `BONNI_TEST_REDIS_BINARY=/pfad/redis-server node tools/test-pdf-outbox.ts`.
Der Runner verwendet echte PostgreSQL-/Redis-Prozesse in einer separat signierten
Testlaufzeit. Die Registered-Queue- und Core/Kontor/Capture-Regressionen laufen
zusätzlich. Die Linux-Abnahme von Container, Unix-Socket, Control Plane und Agent
bleibt separat.
