# Bonni Core x – Bauplan

**Fassung vom 23. Dezember 2026 · Konsolidierte Architektur und Abnahmebedingungen**

Dieser Bauplan beschreibt den vereinbarten Zielzustand für Bonni Core x, seine Apps und Add-ons. Er ersetzt die verstreuten Architekturergänzungen dieses Gesprächs durch eine zusammenhängende Arbeitsgrundlage. Ein Ziel gilt erst nach Umsetzung und den zugehörigen Prüfungen als erfüllt. Der Installationsstand auf Linux wird getrennt nachgewiesen.

## 1. Grundlage und Zuständigkeiten

| Baustein | Aufgabe |
| --- | --- |
| TypeScript, NestJS und Fastify | Backend, native Controller und Services, HTTP-Verarbeitung |
| Polyrepo | Getrennte Repositories für Core, Apps und Add-ons; gemeinsame Pakete werden versioniert eingebunden |
| Zod | Verbindliche Datenverträge und Laufzeitprüfung |
| OpenAPI/Swagger | Aus den Verträgen abgeleitete API-Beschreibung und API-Dokumentation |
| `@bonni/sdk` | Gemeinsame Zod-Schemas, TypeScript-Typen und API-Client für unterstützte Schnittstellen |
| PostgreSQL und Prisma | Dauerhafte Fachdaten, Transaktionen, Datenbereichstrennung und Migrationen |
| Caddy | Vorgeschalteter HTTP-/TLS-Zugang und Weiterleitung |
| Control Plane und Agent | Verwaltung, Zustandsabfragen und kontrollierte Betriebsaktionen |
| WebSockets | Echtzeitaktualisierungen der StüberlApp, zunächst Barkeeper |
| Redis und BullMQ | Hintergrundaufträge der KontorApp, zunächst PDF-Verarbeitung; OCR folgt über freigegebene Worker |
| Winston | Strukturierte technische Protokollierung mit dem vorhandenen Bonni-Diagnosekontext |

Das bestehende Frontend ist die verbindliche Grundlage: Layout, Navigation, Profilmenüs, Desktop, Fenster und Bedienabläufe bleiben erhalten. Technische Verbesserungen werden hinter den vorhandenen Ansichten umgesetzt. Laufende Eingaben, Warenkörbe und die Mitgliederauswahl dürfen durch Hintergrundaktualisierungen nicht zurückgesetzt werden.

Polyrepo trennt Quellcode. Datenbankrollen begrenzen Datenzugriffe. Prozess- und Containergrenzen begrenzen die Auswirkungen ausgeführten Codes. Diese drei Aufgaben werden getrennt umgesetzt und geprüft.

## 2. Gemeinsame Verträge und Berechtigungen

### Eine Quelle für Datenformate

Ein- und Ausgabedaten werden einmalig als Zod-Schemas definiert. Daraus entstehen TypeScript-Typen und die OpenAPI-Beschreibung. Das SDK übernimmt die ursprünglichen Zod-Schemas direkt und ergänzt den abgeleiteten API-Client. Ein Rückweg von OpenAPI zu neu erzeugten Zod-Schemas ist keine zweite verbindliche Quelle.

Transportverträge müssen eindeutig serialisierbar und für OpenAPI darstellbar sein. Fachliche Transformationen oder eigene Prüfungen, die OpenAPI nicht vollständig ausdrücken kann, bleiben ausdrücklich in Zod beziehungsweise im zuständigen Service erhalten. Ein- und Ausgabevarianten werden getrennt behandelt.

Neue native Nest-Controller verwenden Zod-DTOs mit einer geprüften Integration wie `nestjs-zod`. Die bestehenden funktionalen Routen werden entsprechend dem Migrationspfad in Abschnitt 3 übernommen. Eine bloße Paketinstallation ersetzt diese Integration nicht.

Die Eingabeprüfung erfolgt im Core vor der Fachverarbeitung. Für migrierte Endpunkte wird auch die Antwortvalidierung eingerichtet. Das SDK darf bereits vor dem Versand prüfen; serverseitige Prüfungen bleiben trotzdem erforderlich.

### Versionierung und Freigabe

Das SDK wird als eigenes versioniertes Paket gepflegt. CI erzeugt und prüft Verträge, OpenAPI und Client bei Vertragsänderungen. Eine Veröffentlichung erfolgt kontrolliert aus einem geprüften Stand. Paketregistry und Veröffentlichungsrechte müssen vor der ersten Veröffentlichung feststehen; ein noch nicht veröffentlichtes Paket wird nicht als verfügbar ausgegeben.

Jede App bindet eine ausdrücklich unterstützte SDK-Version ein. Core-Updates erzwingen keine ungeprüften App-Updates. Änderungen an bestehenden Schnittstellen benötigen einen Kompatibilitätsnachweis oder eine neue parallel unterstützte Vertragsversion. Diese Zusage gilt innerhalb der x-Linie; sie erweitert nicht automatisch die Unterstützung auf die regulären Legacy-Apps.

### Autorisierung

Der Core entscheidet zur Laufzeit über Identität, Sitzung, App-Zugriff, einzelne Aktionen und sichtbare Datenfelder. Er prüft dies unabhängig davon, ob ein Aufruf aus dem offiziellen SDK stammt. Ein manipuliertes SDK darf keine zusätzlichen Rechte ermöglichen.

Bestehende Origin-Prüfungen, Anmeldelimits, Body-Grenzen, Sitzungswiderrufe, Zwei-Faktor-Anforderungen, Datenbankrollen und Transaktionsregeln bleiben wirksam. Protokolle enthalten keine Kennwörter, Zugriffstokens, privaten Schlüssel oder unnötigen Beleginhalte. Swagger erhält keine Sonderrechte; geschützte Spezifikationen und API-Aufrufe bleiben geschützt.

## 3. Native Nest-Architektur und Abbau des Legacy-Adapters

Die erzeugten Nest-Controller um funktionale Altcontroller sind eine Übergangslösung. Ein Controller, der lediglich an den bisherigen Router weiterleitet, gilt noch nicht als fachlich nativ portiert. Die früher genannten 346 Routen und 21 Module beschreiben einen historischen Prüfstand, keinen aktuellen Abbaufortschritt.

**Neue Domänen werden direkt als native Nest-Module mit Controllern, injizierten Services und Zod-DTOs gebaut.** Neue dauerhafte Fachabstraktionen werden nicht in die alte Request-/Response-Fassade eingebaut.

Für jede Bestandsdomäne führt das Migrationsregister folgende Angaben: Routen und Verbraucher, verantwortlicher Bereich, Status, verbleibende Adapterabhängigkeiten, Abnahmetests und nächste konkrete Aufgabe. Der Status lautet `Adapter`, `native Umsetzung`, `in Abnahme` oder `Adapter entfernt`.

Die Übernahme erfolgt in fünf Schritten:

1. Bestehende URLs, Datenformate, Fehlercodes, Rechte und Frontend-Abläufe erfassen.
2. Fachlogik in injizierbare Services überführen und native Controller anbinden.
3. Fachverhalten, unerlaubte Zugriffe, Wiederholungen und Ausfälle vergleichend prüfen. Produktive Finanzaktionen werden dabei nicht doppelt ausgeführt.
4. Die Routen eindeutig auf die native Umsetzung umschalten und die vereinbarten Verbraucher erhalten.
5. Ersetzte Handler, generierte Hüllen und überflüssigen Adaptercode entfernen.

Native Endpunkte müssen die gemeinsamen Schutzmaßnahmen aus Abschnitt 2 durchlaufen. Scheitert die Gleichwertigkeit, wird die Umschaltung gestoppt. Es bleiben nicht dauerhaft zwei produktive Implementierungen derselben Route bestehen.

Wenn keine produktiven Verbraucher mehr auf die Übergangsschicht angewiesen sind, werden Dispatcher, Request-/Response-Fassade und Modulgenerierung aus dem Laufzeitpfad entfernt. Die Bonni-App-Verwaltung mit ihren Installations-, Rechte- und Lebenszyklusregeln bleibt erhalten.

## 4. Vertrauensklassen und Ausführungsgrenzen

| Klasse | Zulässige Ausführung | Zugriff auf Core |
| --- | --- | --- |
| Core und ausdrücklich freigegebene First-Party-Apps | Hauptprozess zulässig | Begrenzte, zugewiesene Services und Datenbereiche |
| Externe Add-ons und fremder Code | Eingeschränkter Prozess, Sandbox oder Container außerhalb des Hauptprozesses | Ausschließlich freigegebene HTTP-/IPC-Verträge |
| PDF-/OCR-Parser, auch aus First-Party-Apps | Zwingend wirksame Container-/Sandbox-Isolation | Auftragsbezogene Eingaben und Ausgaben über lokale Volumes oder IPC |

Die Vertrauensklasse wird durch die Installations- und Freigabepolitik bestimmt. Eine Erweiterung kann sich diese Einstufung nicht selbst im Manifest erteilen. Eine Herkunftssignatur allein verleiht keine zusätzlichen Fach- oder Datenrechte.

Externe Erweiterungen erhalten keine Prisma-Clients, Core-Datenbankzugänge, privaten Schlüssel oder uneingeschränkten Serviceobjekte. Worker-Threads sind für vertrauenswürdige CPU-Arbeit geeignet, bilden aber keine ausreichende Sicherheitsgrenze für fremden Code. Auch ein Child-Process mit denselben uneingeschränkten Betriebssystemrechten genügt dafür nicht.

Bei Deaktivierung werden die Fähigkeiten der Erweiterung widerrufen, neue Aufträge gesperrt und zugehörige Prozesse kontrolliert beendet. Bereits bestehende Verbindungen dürfen keine widerrufenen Zugriffe weiter ermöglichen.

## 5. Finanzübergabe und einheitlicher Outbox-Vertrag

### Fachliche Zuständigkeit

Stüberl besitzt seine Verkaufs- und Bierdeckeldaten. Kontor besitzt die daraus entstehenden Buchhaltungsdaten. Stüberl reicht freigegebene Vorgänge über definierte Verträge ein; es erhält dadurch keine direkten Schreibrechte auf Kontor-Tabellen.

Fachänderung und zugehöriger Versandauftrag werden gemeinsam in einer Datenbanktransaktion gespeichert. Die Bestätigung an den Benutzer erfolgt erst nach dem dauerhaften Speichern. Der anschließende Versand ist wiederholbar. Kontor erkennt bereits verarbeitete Vorgänge dauerhaft und weist widersprüchliche Wiederholungen ab.

Beleg-, Forderungs-, Nachrichten- und Buchungsreferenzen sowie die fachliche Änderungshistorie bleiben in der Datenbank nachvollziehbar. Technische Logs ersetzen diese Aufzeichnungen nicht.

### Gemeinsamer Transport

Ziel ist eine einheitliche `outbox_events`-Struktur mit gemeinsamem Dispatcher, Lease-/Retry-Verhalten und Monitoring. Vorgesehene Kanäle sind `FINANCE_SYNC`, `BULLMQ_PDF` und `BULLMQ_OCR`.

| Feldgruppe | Mindestinhalt |
| --- | --- |
| Identität und Ziel | `eventId`, Quellmodul, `channel`/Ziel, Vertragsversion |
| Wiederholungsschutz | Stabiler `idempotencyKey`, Inhaltsnachweis, fachliche Referenz |
| Zustandsbezug | Datenbereich, Aggregat und zugehörige Revision |
| Zustellung | Status, Versuchszahl, nächster Versuch, Lease und letzter Fehlercode |
| Diagnose | `originRequestId`, Erstellungs- und Zustellzeit |
| Nutzdaten | Zulässige Vertragsdaten oder geschützte Referenzen; keine Dateibinärdaten in Redis |

Die Kombination aus Quellmodul, Kanal und Idempotenzschlüssel ist eindeutig. Identische Wiederholungen liefern denselben Vorgang; veränderte Inhalte unter demselben Schlüssel erzeugen einen Konflikt.

Die gemeinsame technische Zustellung ersetzt keine fachlichen Beleg-, Buchungs- oder Auftragszustände. „An BullMQ zugestellt“ bedeutet nicht „PDF fertig“. Finanzielle Wiederholungen dürfen nach mehreren Fehlversuchen nicht stillschweigend verworfen werden. Für PDF-/OCR-Verarbeitung gelten getrennte Bearbeitungsversuche und ein sichtbarer Fehlerzustand.

**Eine einzige zentrale physische Tabelle darf erst eingeführt werden, wenn die atomare Speicherung unter den tatsächlich unterstützten Datenbankverbindungen und die getrennten App-Rechte nachgewiesen sind.** Eine App bekommt dafür keinen allgemeinen Zugriff auf fremde Schemas. Bis zu diesem Nachweis werden die bestehenden Finanz-Outbox-/Inbox-Tabellen nicht entfernt. Die Transportvereinheitlichung folgt ebenfalls Expand-and-Contract.

## 6. WebSockets mit Revisionen und Wiederabgleich

WebSockets melden Änderungen; Buchungen und Zahlungen laufen weiterhin über die autorisierte HTTP-API. Ein Socket gewährt keine zusätzlichen Datenrechte. Abonnements werden nach Identität, App und freigegebenem Datenbereich begrenzt und bei Widerruf geschlossen oder neu autorisiert.

Jeder Datenbereich erhält eine **dauerhaft gespeicherte, monoton steigende Revision**. Eine fachliche Änderung, ihre Revision und ihr Outbox-Event werden atomar gespeichert. Ein flüchtiger Zähler im Serverprozess oder ein Zeitstempel allein erfüllt diese Regel nicht.

Ein HTTP-Snapshot enthält den zu seinen Daten gehörenden Revisionsstand. Daten und Versionsangabe werden konsistent gelesen. Umfasst eine Ansicht mehrere Datenbereiche, erhält sie die jeweiligen Revisionsstände. Große Sequenzen werden verlustfrei serialisiert.

Zusätzlich kennzeichnet eine `streamId` die Datengeneration. Nach einer Wiederherstellung, die ältere Revisionen zurückbringen kann, beginnt eine neue Generation. Clients dürfen Revisionen verschiedener Generationen nicht miteinander verrechnen.

Beim Wiederverbinden gilt folgende Reihenfolge:

1. Den freigegebenen Eventstream abonnieren und eintreffende Events zunächst puffern.
2. Einen autorisierten HTTP-Snapshot einschließlich `streamId` und Revision laden.
3. Den Snapshot übernehmen; gepufferte Events mit gleichem oder älterem Revisionsstand verwerfen.
4. Neuere Änderungen in Revisionsreihenfolge übernehmen. Bei einer Lücke die autorisierten Deltas ab dem letzten bestätigten Stand anfordern.
5. Bei abgelaufener Delta-Historie, anderer `streamId` oder Pufferüberlauf einen neuen vollständigen Snapshot anfordern.

Ein während des HTTP-Abrufs eintreffendes neueres Event darf nicht durch dessen ältere Antwort überschrieben werden. Nachgeladene Daten aus einer früheren Sitzung oder Mitgliederauswahl werden verworfen. Bestellkorb, Eingaben und Auswahl bleiben erhalten; die endgültige Buchung wird serverseitig gegen die aktuellen Fachregeln geprüft.

Polling bleibt als Rückfall erhalten. Nicht zustellbare Events dürfen nicht zum einzigen Speicherort einer bestätigten Buchung werden.

## 7. PDF-/OCR-Aufträge und Parser-Sandbox

Der vertrauenswürdige Auftragsdienst verwaltet Berechtigungen, Warteschlange und Status. PostgreSQL hält Auftrag, fachlichen Zustand, Ursprungskennung und Ergebnisreferenz dauerhaft. Originale und Ergebnisse verbleiben in der zuständigen geschützten Ablage. Redis hält Transportdaten und zulässige technische Referenzen.

Aufträge müssen nach einem Redis-Verlust aus dem dauerhaften Bestand rekonstruierbar sein. Eine BullMQ-Job-ID allein ist kein dauerhafter fachlicher Doppelungsschutz. Jeder Verarbeitungsschritt verwendet einen stabilen Auftragsschlüssel und kann ein bereits vorhandenes Ergebnis erkennen oder vervollständigen. Die Erzeugung eines PDFs darf nicht nebenbei erneut eine Rechnung oder Buchung anlegen.

Berechtigungen, Dokumentversion, Löschstatus und erforderliche Freigaben werden vor dem Lesen und vor der endgültigen Übernahme erneut geprüft. Ein Auftrag überlebt einen Ausfall, erhält dadurch aber keine unbegrenzt gültige private Freigabe. Fehlt eine erforderliche erneute Autorisierung, bleibt dies als eigener Zustand erkennbar.

**Jeder Parser läuft ohne Netzwerkzugriff in einer wirksamen Sandbox oder einem Container.** Das gilt auch für interne Ghostscript-, Poppler-, Tesseract-, PDF- und Bildverarbeitung. Der Auftragsdienst außerhalb dieser Grenze übernimmt Redis-/Datenbankkommunikation und Autorisierung.

Die Parser-Umgebung erhält ausschließlich auftragsbezogene Eingaben, einen begrenzten Ausgabebereich und kontrolliertes lokales IPC. Sie erhält weder die vollständige Belegablage noch Core-Geheimnisse, Datenbankzugänge, Benutzer-Home-Verzeichnisse oder einen Docker-Socket. Eingaben und ausführbarer Code werden nur lesend bereitgestellt. Ausgaben werden vor Übernahme erneut geprüft.

Netzwerk-, Speicher-, CPU-, Prozess- und Dateigrenzen müssen außerhalb des Parsers durchgesetzt werden. Ein bereinigtes Prozessumfeld und ein V8-Limit allein genügen nicht. Ist die vorgeschriebene Isolation nicht verfügbar, wird die Verarbeitung gesperrt; es gibt keinen ungeschützten Parser-Fallback.

## 8. Upload-Prüfung und kontrollierte Dateibereinigung

### Vor der Verarbeitung

Dateiendung und vom Client angegebener MIME-Typ gelten nicht als Inhaltsnachweis. Der Upload-Dienst prüft tatsächliche Größe, erlaubten Typ und Dateisignatur/Magic Bytes, bevor OCR oder ein PDF-/Bildparser gestartet wird. Widersprüchliche oder unbekannte Inhalte werden abgewiesen beziehungsweise isoliert.

Ein passender Header ersetzt keine begrenzte Inhaltsprüfung. Seitenzahl, Bildabmessungen, dekomprimierte Daten, Speicher und Zeit werden zusätzlich begrenzt. Strukturierte XML-Belege erhalten eine eigene sichere Parserregel; sie werden nicht wie Binärdateien anhand einer Endung freigegeben.

### Abgleich und Bereinigung

Der Abgleich prüft Dateien ohne gültige Datenbankreferenz und Datenbankreferenzen auf fehlende Dateien. Er erfasst nur registrierte Ablagebereiche. Fremde Dateien und Ziele außerhalb dieser Bereiche bleiben unberührt; symbolischen Links wird nicht nach außen gefolgt.

Bei nicht erreichbarer Datenbank, unvollständiger Bestandsaufnahme oder nicht erreichbarem Speicher wird der Lauf ohne Verschieben oder Löschen beendet. Aktive Uploads, laufende Aufträge, Versionen, Aufbewahrungsfristen und Löschsperren werden berücksichtigt.

Eine Datei gilt erst nach zwei erfolgreichen vollständigen Abgleichen ohne gültige Referenz als bestätigte Waise. Vor jedem Verschieben oder Löschen wird die Referenz erneut geprüft. Das verhindert, dass ein paralleler Upload zwischen Dateispeicherung und Datenbankabschluss bereinigt wird.

Bestätigte Waisen werden frühestens nach 24 Stunden Dateialter in einen geschützten Quarantänebereich verschoben. Eine endgültige Löschung erfolgt frühestens nach 30 Tagen in Quarantäne und nur ohne Referenz, laufenden Vorgang, Aufbewahrungspflicht oder Löschsperre. Fehlende Dateien werden als Integritätsproblem gemeldet; ihre Datenbankeinträge werden nicht automatisch gelöscht.

## 9. Request-Id, Logs und Betriebsüberwachung

Jede eingehende Fastify-Anfrage erhält vor der Fachverarbeitung eine serverseitig erzeugte eindeutige Kennung. Der HTTP-Header heißt **`Request-Id`**; interne Felder heißen `requestId` beziehungsweise `originRequestId`.

Ein beliebiger eingehender Header ersetzt diese Kennung nicht. Zulässige externe Referenzen werden gegebenenfalls getrennt erfasst. Eine Kennung ist weder Berechtigungsnachweis noch Geheimnis.

Der asynchrone Anfragekontext führt die Kennung automatisch in Winston-Logs weiter. Outbox-Events und Hintergrundaufträge speichern die `originRequestId` dauerhaft und übertragen sie an nachfolgende Prozesse. Wiederholungen behalten die Ursprungskennung und erhalten zusätzlich eine eigene `attemptId`.

Bestehende fachliche `correlationId`-, `messageId`- und Idempotenzfelder behalten ihre Bedeutung. Die technische Anfragekennung überschreibt diese Felder nicht. Parallele Vorgänge müssen getrennte Diagnosekontexte behalten.

Die Überwachung erfasst mindestens den ältesten offenen Outbox-Eintrag, Zustellfehler, Warteschlangenlänge, fehlgeschlagene oder auf Autorisierung wartende Aufträge, Socket-Abbrüche, bestätigte Waisen und fehlende referenzierte Dateien.

Der Tagesbetrieb bereits laufender Apps darf nicht von einer ständig erreichbaren Control Plane abhängen. Deren Ausfall verhindert gegebenenfalls neue Verwaltungsaktionen, aber nicht pauschal jede Buchung. Lokale Sicherheitsprüfungen bleiben wirksam. Gemeinsame Host- und Datenbankabhängigkeiten werden im Ausfalltest ausdrücklich berücksichtigt.

## 10. Prisma-Migrationen nach Expand-and-Contract

Ein Schema-Update wird nicht als einzelner Schritt aus destruktiver Migration und anschließendem App-Neustart ausgeführt. Alte und neue freigegebene Anwendungen müssen während des vorgesehenen Übergangs mit dem Schema arbeiten können.

| Phase | Verbindliches Vorgehen |
| --- | --- |
| Expand | Neue Tabellen/Spalten kompatibel ergänzen. Noch verwendete Felder erhalten. Keine sofortige Umbenennung oder Entfernung. Neue Pflichtfelder zunächst kompatibel einführen. |
| Übertragen | Daten in begrenzten, wiederholbaren Batches übertragen. Fortschritt und Fehler dauerhaft erfassen. Bestehende Schreibvorgänge berücksichtigen; eine erforderliche Doppelschreibphase wird ausdrücklich implementiert und geprüft. |
| Umschalten | Datenvollständigkeit und fachliche Ergebnisse prüfen. Verbraucher kontrolliert auf die neue Struktur umstellen. Alte und neue Versionen gegen die Übergangsstruktur testen. |
| Contract | Erst in einem getrennten Folgerelease entfernen, wenn keine unterstützten aktiven Verbraucher oder vorgesehenen Rückkehrversionen die alten Felder mehr benötigen. |

DDL erhält ein begrenztes Lock-Wartebudget. Ein Timeout stoppt den Migrationsschritt; er wird nicht durch unbegrenztes Warten oder wiederholtes Blockieren der Kasse überspielt. Große Indexarbeiten und Datenübertragungen werden entsprechend ihrer tatsächlichen PostgreSQL-Sperrwirkung geplant und unter Last geprüft.

Vor der Freigabe müssen Sicherung und Wiederherstellung geprüft sein. Ein Image-Rollback ist nur zulässig, wenn dieses Image mit dem vorhandenen Schema kompatibel ist. Nach einer Contract-Phase kann die Rückkehr einen gesonderten Wiederherstellungsplan erfordern.

Expand-and-Contract allein garantiert keine unterbrechungsfreie Gesamtaktualisierung. Auch Dienstumschaltung, laufende Requests, Worker, Datenbankverbindungen und App-Verträge müssen den Übergang bestehen.

## 11. Startwerte und Betriebsschwellen

Die folgenden Werte sind die zu implementierende Startkonfiguration. Abweichungen werden begründet, dokumentiert und mit passenden Tests geprüft. Engere vorhandene fachliche Grenzen bleiben erhalten.

| Parameter | Startwert |
| --- | --- |
| Dateiabgleich | Alle 15 Minuten; vor Bereinigung zwei erfolgreiche vollständige Abgleiche |
| Quarantäne | Frühestens nach 24 Stunden Dateialter ohne gültige Referenz |
| Endgültige Waisenlöschung | Frühestens nach 30 Tagen Quarantäne; Referenzen und Sperren erneut prüfen |
| Orphan-Warnung | Ab 100 bestätigten Waisen; fehlende referenzierte Dateien separat melden |
| Outbox-Warnung | Ältester nicht zugestellter Eintrag älter als 5 Minuten |
| Zustell-Lease | 2 Minuten; danach kontrollierte Wiederaufnahme statt dauerhafter Blockierung |
| Zustell-Backoff | Beginn bei 1 Sekunde, exponentiell bis höchstens 60 Sekunden |
| PDF-/OCR-Bearbeitungsversuche | Höchstens 5 automatische Versuche; danach sichtbarer Bearbeitungsfehler, kein stilles Verwerfen |
| Parser-Parallelität | Zunächst 1 Parserauftrag je Worker-Instanz |
| Parser-Ressourcen | Startprofil: 512 MiB Gesamtspeicher, 1 CPU, höchstens 32 Prozesse und 256 MiB temporärer Speicher |
| Parser-Laufzeit | Höchstens 45 Sekunden pro Auftrag; danach kontrolliert beenden und Fehler erfassen |
| PDF-Zusammenführung | Höchstens 40 MiB Eingaben und 15 MiB Ausgabe; vorhandene engere Uploadgrenzen gelten zusätzlich |
| Socket-Rückfallabfrage | Spätestens alle 30 Sekunden, solange der Echtzeitkanal nicht zuverlässig verfügbar ist |
| Socket-Reconnect-Backoff | Höchstens 30 Sekunden |
| Delta-Historie | Zunächst 24 Stunden; danach ausdrücklicher Snapshot-Neuaufbau |
| Client-Eventpuffer | Höchstens 1.000 Events; bei Überschreitung Snapshot-Neuaufbau |
| DDL-Lock-Wartezeit | Höchstens 1 Sekunde pro Versuch; bei Überschreitung abbrechen und neu planen |
| Backfill | Zunächst höchstens 1.000 Zeilen und 1 Sekunde pro Transaktion; bei Bedarf kleinere Batches |

## 12. Abnahmematrix und Umsetzungsschritte

Die Matrix legt fest, was vor einer Fertigmeldung nachzuweisen ist. Sie ist keine Liste bereits bestandener Prüfungen.

| Zielbaustein | Pflicht-Test | Messbarer Grenzwert / erwartetes Ergebnis |
| --- | --- | --- |
| Frontend erhalten | Bestehende Ansichten und Bedienabläufe vor/nach der Änderung vergleichen | Keine unbeabsichtigte Änderung an Layout, Navigation, Bestellkorb oder Auswahl; zugehörige Regressionstests bestehen |
| Zod und SDK | Ungültige Eingaben, fehlerhafte Antworten und manipulierten Client prüfen | Ungültige Daten werden abgewiesen; keine Rechteausweitung durch den Client |
| Vertragskompatibilität | Jede erklärte unterstützte App-/SDK-Version gegen den neuen Core prüfen | Alle freigegebenen Kombinationen bestehen; keine stillen Vertragsbrüche |
| Native Nest-Domänen | Inventar und Fach-/Rechtevergleich je Domäne | Neue Domänen ohne neue fachliche Legacy-Routen; übernommener Adapterpfad nach Abnahme entfernt |
| Getrennte Datenrechte | Stüberl-Zugang gegen Kontor-Schreiboperationen prüfen | Direkter Fremdzugriff verweigert; zulässige Vertragsübergabe funktioniert |
| Outbox-Atomarität | Abbruch vor/nach Commit und vor/nach Versand auslösen | Kein verlorener bestätigter Vorgang; genau ein fachliches Ergebnis bei Wiederholung |
| Gemeinsamer Dispatcher | Finanz- und BullMQ-Kanal mit gleicher Zustellbasis prüfen | Gemeinsame Retry-/Lease-/Monitoring-Regeln; Fachzustände bleiben getrennt |
| Socket-Reihenfolge | Events während eines HTTP-Snapshots vertauscht und doppelt zustellen | Kein Rücksprung auf ältere Revisionen; Lücken führen zu Delta-Abruf oder neuem Snapshot |
| Wiederverbindung | Gerät offline nehmen, weiter buchen, wieder verbinden | Gleicher autorisierter Endstand; keine doppelte Buchung; laufende Eingaben bleiben erhalten |
| Neue Datengeneration | Älteren Datenbestand wiederherstellen und alte Events zuspielen | Alte `streamId` wird nicht mit der neuen Sequenz vermischt |
| Redis-/Worker-Ausfall | Redis-Daten verlieren und Worker nach einem Teilergebnis beenden | Auftrag rekonstruierbar; kein doppeltes fachliches Ergebnis; fehlende Autorisierung erkennbar |
| Parser-Isolation | Netzwerk, fremde Dateien, Ressourcenüberschreitung und Absturz provozieren | Netzwerk und Fremdzugriff verweigert; Grenzen aus Abschnitt 11 wirksam; Core bleibt betriebsfähig |
| Upload-Prüfung | Falsche Endung, falschen MIME-Typ und beschädigten Inhalt einspeisen | Kein ungeprüfter Parser-/OCR-Aufruf; begrenzter Fehlerpfad |
| Dateibereinigung | Aktiven Upload, DB-Ausfall, Waise, Löschsperre und fehlende Datei prüfen | Bei Unsicherheit 0 Verschiebungen/Löschungen; 24-h-/30-Tage-Regeln eingehalten |
| Request-Id | Parallele Requests mit gefälschten Headern und anschließendem Retry prüfen | Eindeutige serverseitige IDs; gleiche Ursprungskennung über den Vorgang, getrennte Versuche |
| Schema-Update | Während Expand, Backfill und Umschaltung mit freigegebenen App-Versionen buchen | Keine verlorene/doppelte bestätigte Buchung; Lock- und Batch-Budgets eingehalten |
| Control Plane | Verwaltung während laufendem Kassenbetrieb abschalten | Zulässige Buchungen laufen weiter; Sicherheitsprüfungen bleiben aktiv |

Die Umsetzung erfolgt in getrennt prüfbaren Schritten: zuerst Verträge und native Schutzintegration, danach versionierter Echtzeitabgleich, gemeinsame Zustellung und isolierte Dokumentverarbeitung. Bereinigung wird erst nach Bestandsvorschau und bestandenen Schutztests aktiviert. Jeder Schritt dokumentiert die betroffenen Versionen, Tests und noch offenen Punkte.

Die Herkunftsreferenz unter `migration/typescript` bleibt unverändert. Der Abgleich zwischen den Core-Linien folgt den bestehenden Repository-Regeln; neue Prüfstände werden nicht ohne tatsächlichen Nachweis vorgerückt.
