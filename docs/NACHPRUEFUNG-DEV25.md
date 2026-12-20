# Bonni-Core-0.1.22-x-DEV25 · redundante Datenbankübertragung

Stand: 11.12.2026. Der in DEV24 reproduzierte Fehler bei der Übertragung von Transaktionen ist behoben. Die Änderungen sind in den aktiven Fachquellen von main und x eingepflegt. Produktive Datenbanken und BoCo wurden nicht angesprochen.

## Was geändert wurde

Der Router führt einen fachlichen Transaktions-Callback einmal auf der primären Datenbank aus. Die daraus entstandenen Zeilenänderungen werden jetzt innerhalb derselben PostgreSQL-Transaktion in einem dauerhaften Journal erfasst. Die Ersatzdatenbank erhält vollständige Datensätze mit den ursprünglichen IDs, Zahlen, Zeitstempeln, JSON- und Binärwerten. Der Geschäftsvorgang wird dort nicht erneut berechnet.

Ein vollständiges Änderungspaket und seine Empfangsbestätigung werden auf der Ersatzdatenbank in einer Transaktion gespeichert. Erst danach entfernt die Quelle ihren Auftrag. Bei einer verlorenen Bestätigung erkennt ein erneuter Versuch den bereits gespeicherten Empfang: Buchungen und Erhöhungen werden nicht doppelt ausgeführt. Bei einem Abbruch der Quelltransaktion werden weder Teiländerungen noch Übertragungsaufträge bestätigt.

Ein Hintergrundarbeiter holt offene Pakete nach, auch nach einem Prozessneustart. Schreibvorgänge eines Datenbereichs und Übertragungsarbeiter werden über PostgreSQL-Sperren geordnet. Nicht vorbereitete Tabellen und Schemaabweichungen werden erkannt. Bei unabhängig veränderten Zielwerten oder eigenen offenen Schreibaufträgen der zweiten Datenbank stoppt die Übertragung mit einem Konflikt; vorhandene Daten werden nicht pauschal überschrieben. Der ausstehende Auftrag bleibt erhalten.

Die Admin-Auskunft zur Datenbank enthält den Spiegelungsstatus mit offenen Paketen und Fehlercode. Bei Ausfall der primären Datenbank erfolgt kein stilles erneutes Ausführen des Callbacks auf einer möglicherweise veralteten Ersatzdatenbank. Die Auswahl einer anderen führenden Datenbank erfordert einen geprüften, konsistenten Stand.

## Vorhandene Daten erhalten

Es ist kein Wechsel des Datenbanksystems, keine neue fachliche Datenbank und kein erneutes Anlegen von Mitgliedern, Buchungen oder Berechtigungen erforderlich.

Für bestehende Installationen ergänzt `npm run database:mirror-prepare` technische Schemas wie core_mirror und deren Journal-/Empfangstabellen sowie eigene Trigger. Der Befehl verwendet keinen Prisma-Reset, kein TRUNCATE, keinen Dump-Restore und keine Schreibzugriffe auf fachliche Zeilen. Er kann wiederholt ausgeführt werden. Laufzeitkonten erhalten dadurch keine DDL-Rechte und keinen Zugriff auf fremde Datenbereiche.

Der Befehl benötigt die bereits vorhandenen Wartungs-/Owner-Rechte. Bei Bedarf liefern DATABASE_MAINTENANCE_URL und REDUNDANT_DATABASE_MAINTENANCE_URL ausschließlich die Wartungszugangsdaten für die konfigurierten Ziele. Ohne separate Wartungsvariable wird DATABASE_URL als Zugangsdatenquelle verwendet. Adressen und Datenbanknamen kommen weiterhin aus der bestehenden Datenbereichskonfiguration. Kennwörter werden nicht ausgegeben.

Bei einer neuen Installation richtet der bestehende Datenbank-Bootstrap die technischen Journale nach den fachlichen Schemas ein. Für die Vorbereitung eines bereits eingerichteten Bestands ist der gezielte Vorbereitungsbefehl vorgesehen.

Der reale Vorbereitungsbefehl wurde mit bereits gefüllten Testdatenbanken ausgeführt: Die Inhalte aller **87 Core-Geschäftstabellen** waren vor und nach der Vorbereitung unverändert. Die Inhalte dieser Tabellen stimmen auch zwischen primärer und redundanter Datenbank vollständig überein. Der Vergleich berücksichtigt komplette PostgreSQL-Zeilen und nicht nur die Anzahl der Konten. Nachweis: verification/mirror-prepare-result.json.

## Prüfungen

| Prüfung | Ergebnis |
| --- | --- |
| Bestehende Daten vor Installation und Wiederholung | Unverändert |
| Zusammengehörige Quelländerungen einschließlich Fremdschlüssel | Als vollständiges Paket übertragen |
| IDs, große Dezimalwerte, JSON-Zahlen, Bytea und Datenbankdefaults | Identisch erhalten |
| Rücknahme einer Quelltransaktion | Keine Teiländerungen und keine offenen Aufträge |
| 24 gleichzeitige Erhöhungen | Vollständig und in korrekter Reihenfolge übertragen |
| Ersatzdatenbank nicht erreichbar | Auftrag bleibt dauerhaft erhalten; später erfolgreich nachgeholt |
| Ziel bestätigt, Quittierung auf Quelle fällt aus | Wiederholung ohne doppelte Anwendung |
| Neuer Worker-Prozess | Bestehendes Journal erfolgreich fortgesetzt |
| Konflikte und Ziel-Constraintfehler | Zielpaket vollständig zurückgenommen, Auftrag behalten, bestehende Zielwerte erhalten |
| Mengenänderungen, zusammengesetzte Schlüssel und kaskadierende Löschungen | Konsistente Zielzustände |
| Unterschiedliche Zeitzonen der Verbindungen | Vergleich durch UTC-normalisierte Zeilen korrekt |
| Neue nicht vorbereitete Tabellen oder mehrdeutige Schlüssel | Sichere Ablehnung |
| Echte Prisma-Transaktion im Core | Callback einmal ausgeführt, verknüpfte Datensätze auf beiden Seiten |
| Primäre Datenbank nimmt keine Verbindungen an | Zugriff meldet Fehler; Callback wird nicht auf Ersatz erneut ausgeführt |
| Getrennte Datenbereichsrechte | Privacy-Konto kann das Core-Journal nicht lesen |
| Vorbereitung bestehender Datenbanken | Alle 87 Core-Tabellen unverändert und auf beiden Seiten identisch |

Core x besteht 127 Einzeltests: 69 Backend-, 22 Frontend-, 23 Transport-/Verbindungs- und 13 neue PostgreSQL-Journaltests. Hinzu kommen 27 benannte Rechte-/Anbindungsabläufe, die Prüfung des Vorbereitungsbefehls und der bestehende HTTP-/Chromium-/Start-/Stopp-Durchlauf. main wurde separat gebaut; 54 bestehende Regressionstests und dieselben 13 Journaltests bestehen dort ebenfalls.

Die Datenbanken waren ausschließlich temporäre Testinstanzen mit synthetischen Bestandsdaten. Es wurden keine vorhandenen produktiven Daten zurückgesetzt, gelöscht oder ersetzt. Die Herkunftsreferenz unter migration/typescript bleibt unverändert.

## Grenzen und Betrieb

Geprüft wurde auf Linux x64 mit Node.js 24 und isoliertem PostgreSQL. Ein BoCo-Deployment und ein echter Stromausfall zweier Hosts wurden nicht durchgeführt. Der Test mit einem nicht erreichbaren Ziel und einem neuen Worker-Prozess belegt die dauerhafte Wiederholung, ersetzt aber keine komplette Infrastrukturabnahme.

Eine Ersatzdatenbank kann während eines Ausfalls hinterherhinken. Offene Pakete bleiben deshalb sichtbar. Unabhängiges gleichzeitiges Schreiben auf beiden Seiten, schon vorher auseinanderlaufende Altbestände und abweichende Schemas werden nicht durch blindes Überschreiben repariert. Vor einer manuellen Umschaltung, fachlichen Schemamigration oder Wiederherstellung müssen offene Pakete und Konflikte geprüft werden. Nach einer Dump-Wiederherstellung sind auch die kopierten technischen Journale fachgerecht abzugleichen; eine automatische Katastrophenumschaltung ist kein Bestandteil dieser Korrektur.

Die Journale benötigen eindeutig identifizierbare Zeilen. Nicht unterstützte Partitionen oder ausschließlich mehrdeutige/nullable eindeutige Schlüssel führen zu einer ausdrücklichen Ablehnung bei der Vorbereitung. Vollständige fachliche StüberlApp-x-Freigabe und echte externe Anbieter sind separate Prüfungen.

Aktuelle Nachweise unter verification: rights-integrations-result.json, mirror-prepare-result.json, mirror-prepare-existing.log, backend-regressions.log, full-core-http-result.json und die Protokolle mit Präfix dev25. Ältere DEV24-Berichte bleiben als historische Befunde erhalten.
