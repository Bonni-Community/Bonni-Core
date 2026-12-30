# Bonni Core x · NestJS/Fastify

> Vollständiger konsolidierter Bauplan: [Fassung vom 23.12.2026](bauplan/Bonni-Core-x-Bauplan-20261223.md). Diese datierte Fassung enthält auch die neueren Regeln zu Worker-Sandbox, Outbox-Vereinheitlichung, WebSocket-Revisionen, Expand-and-Contract und Abnahmeschwellen. Die folgenden Architekturangaben dokumentieren den bisherigen Stand; bei Planabweichungen ist die konsolidierte Fassung maßgeblich.

Die eigene Projektstruktur besteht aus Programmeinstieg, Backend, Frontend, HTTP-Transport und gemeinsamen Verträgen. Das bisherige Backend ist vollständig in apps/backend aktiv. Die unveränderte Herkunftsreferenz bleibt separat erhalten.

## Laufzeit

| Baustein | Verantwortung |
| --- | --- |
| apps/api | Konfiguration im Projektstamm laden und vollständige Core-Laufzeit starten; App-Fabrik für Plattform, Local und Emergency |
| apps/backend | Vorhandene Fachcontroller, Services, Berechtigungen, Datenbereiche, Modulports und Betriebshelfer |
| packages/http | Fastify-Adapter, Nest-Modulgenerierung, Methodendeklarationen, begrenzte Parser, Antworten, Cookies und sichere statische Dateien |
| apps/frontend | Bestehende React-Oberfläche mit demselben Ursprung wie die API |
| packages/contracts | Version und gemeinsame transportunabhängige Datentypen |

Der HTTP-Baustein erzeugt für bekannte Routengruppen Nest-Module und Controller mit Methoden-/Pfad-Metadatenregistrierung. Der historische Portierungsprüfstand umfasste 346 Methoden-/Pfadkombinationen, 20 Domänencontroller und 21 Nest-Module; diese Zahlen sind keine fortlaufend gültige Bestandsangabe. Die Fachhandler werden dabei weiterhin über die Übergangsschicht aufgerufen. Hinterlegte Guards, Validierung und Fachcontroller werden in ihrer Reihenfolge ausgeführt. Regex-Einstiege und später veröffentlichte App-Routen erreichen den abschließenden Nest-Dispatcher.

Die bestehenden funktionalen Controller werden über eigene typisierte Request-/Response-Adapter auf Fastify abgebildet. Der Adapter unterstützt die vom Core verwendeten Antwortformen einschließlich JSON, Binärdaten, Cookies, Dateien und asynchroner Fehlerweitergabe. Die Fachlogik bleibt an ihren Services und Prisma-Transaktionsgrenzen. Es gibt keine Express-Laufzeitabhängigkeit.

NestJS/Fastify wird entsprechend dem offiziellen Adaptermodell eingesetzt: https://docs.nestjs.com/techniques/performance. Die Modulgraphen werden dynamisch aufgebaut: https://docs.nestjs.com/fundamentals/dynamic-modules.

## Verbindlicher Migrationspfad aus der HTTP-Übergangsschicht

Die funktionalen Altcontroller und die daraus erzeugten Nest-Controller sind ein Migrationspfad, keine dauerhafte zweite Framework-Architektur. Ein generierter Nest-Controller, der nur an den bisherigen Router weiterleitet, gilt noch nicht als fachlich nativ portiert.

Neue Domänen werden direkt als native Nest-Module mit fachlichen Controllern, injizierten Services und expliziten Ein-/Ausgabe-DTOs aus Zod aufgebaut. Dafür ist eine passende Integration wie nestjs-zod zu verwenden und auf die eingesetzte Nest-/Zod-Version zu prüfen. OpenAPI und SDK bleiben aus denselben Verträgen abgeleitet. Neue dauerhafte Fachabstraktionen werden nicht in den Legacy-Router eingebaut.

Für authentifiziert geladene First-Party-Fachmodule ergänzt der unveröffentlichte Arbeitsstand vom 29.12.2026 den optionalen Port `services.nativeModules` mit Vertrag `bonni.native-modules/v1`. Die App registriert vor der Hostinitialisierung ein echtes Nest-Modul und ihre eigene Zulassungsprüfung. Der Host prüft die tatsächlichen Nest-Routen auf den eigenen App-/Add-on-Prefix, ergänzt die bereits vorhandene native Ingresskette um die bestätigte Core-Sitzung und die App-Zulassung und aktiviert den Zugang erst beim bestehenden Loader-Publish. Methoden laufen unmittelbar in Nest-Controllern und injizierten Services. Der Host wartet beim Abschalten auf bereits zugelassene Controllerarbeit; weitere Aufrufe werden synchron gesperrt. Eine nachträgliche neue Route verlangt einen Neustart. Altmodule behalten ihren bisherigen Router. [Vertrag, Grenzen und Prüfungen](NATIVE-FACHMODULE-20261229.md).

Eine neue native Route darf die bestehenden Schutzmaßnahmen nicht überspringen: Origin-/IP-/Body-Grenzen, authentifizierte Identität und Sitzung, App-/Datenrechte, Diagnosekontext, Fehlerbehandlung und finanzielle Transaktionsgrenzen müssen vor der Freigabe gleichwertig wirksam sein. Ein direkter Controller-Einstieg ohne diese Einbindung ist kein zulässiger Migrationsschritt.

Für jede Domäne wird der Stand in einem Migrationsregister geführt: verantwortlicher Bereich, vorhandene Routen, Status (Adapter/native/in Abnahme/entfernt), betroffene Verbraucher, Prüfungen und konkrete nächste Aufgabe. Eine Übergangslösung in laufenden Arbeiten bleibt ausdrücklich offen, bis ihr nativer Ersatz geprüft ist; sie darf nicht allein wegen einer generierten Controllerklasse als abgeschlossen markiert werden.

Die Migration erfolgt je Domäne:

1. Bestehende Verträge, Status-/Fehlercodes, Berechtigungen und tatsächliches Frontend-Verhalten erfassen; konkrete Abnahmetests festlegen.
2. Fachlogik in injizierbare Services überführen und native Nest-Controller mit den gemeinsamen Zod-DTOs anbinden.
3. Alte und neue Umsetzung auf Fachverhalten, unerlaubte Zugriffe, Wiederholungen und Ausfälle vergleichen. Vergleichende Tests dürfen keine produktiven Finanzoperationen doppelt ausführen.
4. Die Routen eindeutig auf die native Umsetzung umschalten; URL, unterstützte Verträge und Frontend bleiben erhalten, soweit keine ausdrückliche fachliche Änderung beschlossen wurde.
5. Überflüssige funktionale Routen, generierte Hüllen und zugehörigen Adaptercode entfernen. Es bleiben nicht dauerhaft zwei produktive Implementierungen derselben Route bestehen.

Die Abnahme verlangt nachgewiesene fachliche und sicherheitsbezogene Gleichwertigkeit, ein unverändertes vereinbartes Frontend sowie das Entfernen des ersetzten Adapterpfads. Blockieren fehlende Schutzmaßnahmen oder abweichende Buchungsergebnisse die Gleichwertigkeit, wird die Umschaltung gestoppt; der bisherige Pfad bleibt bis zur Korrektur maßgeblich.

Der Abbaufortschritt wird aus dem tatsächlichen Routenbestand abgeleitet. Neben der Anzahl nativer Domänen wird die Zahl verbleibender Adapter-Routen ausgewiesen; historische Zählwerte werden nicht als aktueller Erfolg fortgeschrieben. Wenn keine produktiven Verbraucher mehr auf die Übergangsschicht angewiesen sind, werden Dispatcher, Request-/Response-Fassade und Modulgenerierung aus dem produktiven Laufzeitpfad entfernt. Die Bonni-App-Verwaltung und ihre Rechte-/Lebenszyklusregeln bleiben davon unabhängig erhalten.

### Offene Übergangsaufgaben der laufenden Architekturarbeit

| Bereich | Konkrete Aufgabe vor vollständiger Fertigmeldung |
| --- | --- |
| Core-Info und Fähigkeiten | Bestehende funktionale Routen mit ihren Zod-Verträgen auf native Controller umstellen; Antwortformate und Fehlercodes vergleichen |
| OpenAPI-Dokumentation | Native Dokumentationsregistrierung und geschützte Spezifikation aus denselben DTOs bereitstellen; nicht pauschal alle Alt-Routen als dokumentiert ausgeben |
| Echtzeit-Ticket | Nativen Controller mit vollständiger Core-Identitäts-, Origin- und App-Rechteprüfung abnehmen; eine temporäre Router-Anbindung gilt nicht als native Fertigstellung |
| Übrige Bestandsdomänen | Routeninventar und domänenweise Reihenfolge anhand tatsächlicher Kopplungen und vorhandener Abnahmetests erstellen; keine erfundene vollständige Portierung behaupten |

## Schutzregeln

Origin-Prüfung und IP-basierte Authentifizierungsbegrenzung laufen vor dem Lesen teurer Anfragekörper. Die vorhandenen unabhängigen Limits für Anmeldung, öffentliche Kunden-APIs und allgemeine JSON-Routen bleiben wirksam. Rohe Bilddaten bleiben Binärdaten. Chunked-Anfragen werden während des Lesens begrenzt; fehlerhaftes JSON wird ohne enthaltene Kennwörter zurückgegeben.

Die bisherigen Zod-Schemata, Feldfreigaben, Rechteprüfungen, verifizierten Anforderungsidentitäten und AsyncLocalStorage-Kontexte bleiben erhalten. Authentifizierung und Rollen werden aus dem Core aufgelöst. Die Backendtests prüfen insbesondere, dass Anfragen keine fremden Rollen oder Operatoren vorgeben können und widerrufene Ports nicht weiterverwendet werden.

Fastify Helmet übernimmt die Sicherheitsheader mit der bisherigen Core-Konfiguration. Der Transport respektiert die vorhandene Zahl vertrauenswürdiger Proxy-Hops; ungeprüfte Forwarded-Header umgehen die Auth-Limits nicht. Servergrenzen für Header, Anfragezeit, Keepalive und Anzahl von Anfragen bleiben erhalten.

Die Dateiantworten verhindern Verzeichniswechsel und das Entkommen über symbolische Links. Cookie-Antworten erhalten getrennte Pfade sowie HttpOnly, SameSite und Secure entsprechend den jeweiligen Core-Optionen. Mehrere Set-Cookie-Header werden ohne Verdopplung ausgeliefert.

## Daten und Lebenszyklus

Prisma-Assembly, Client-Erzeugung, isolierte Datenbankbereiche, technische Rollen und der Seed sind Bestandteil des Builds beziehungsweise der Einrichtung. Der vollständige Start öffnet getrennte Plattform- und Local-Oberflächen und übernimmt die bisherigen Hintergrundaufgaben und Shutdown-Wege.

Neue Core-Änderungen werden auch in x gepflegt. StüberlApp-x verwendet ausschließlich die x-Linie; reguläre TS-StüberlApp-Pakete werden für Core-x abgelehnt. Vorhandene Betriebshelfer externer Komponenten bleiben als solche erhalten; die aktive Core-HTTP-Laufzeit verwendet TypeScript mit NestJS/Fastify.

## Bauplan: vereinbarte Zielarchitektur (23.12.2026)

Dieser Abschnitt hält die vereinbarten Architekturentscheidungen fest. Er ist kein Nachweis ihrer vollständigen Implementierung oder des installierten Linux-Stands. Es werden ausschließlich Dokumentationsvorgaben ergänzt; Laufzeit, Versionen und historischer main-Abgleich bleiben unverändert.

### Bausteine und Zuständigkeiten

| Bereich | Vorgabe |
| --- | --- |
| Backend | TypeScript mit NestJS und Fastify |
| Repository-Aufteilung | Polyrepo: Core, Apps und Add-ons in getrennten Repositories; mehrere Workspaces innerhalb eines Repositorys sind zulässig |
| Datenverträge | Zod als verbindliche Quelle; gemeinsame Schemas und daraus abgeleitete TypeScript-Typen |
| API und SDK | OpenAPI/Swagger und HTTP-Client aus den Verträgen ableiten; versioniertes @bonni/sdk |
| Betrieb | Caddy sowie Control Plane mit Agent |
| Echtzeit | WebSockets für StüberlApp, zunächst Barkeeper |
| Hintergrundaufträge | Redis und BullMQ für KontorApp, zunächst PDF- und Belegverarbeitung; spätere Nutzung durch weitere Apps möglich |
| Diagnose | Winston mit bestehenden Bonni-Diagnosefunktionen |

### Verträge und Kompatibilität

Zod-Schemas werden direkt im gemeinsamen Vertragspaket bereitgestellt. Ein Rückweg Zod → OpenAPI → Zod ist keine verbindliche Quelle, da benutzerdefinierte Prüfungen und Transformationen dabei verloren gehen können. Ein- und Ausgabeverträge sind getrennt zu berücksichtigen.

Die bestehende eigene HTTP-Anbindung muss ausdrücklich mit Validierung und OpenAPI verbunden werden. Eine Paketinstallation allein gilt nicht als Umsetzung. Eingaben werden serverseitig geprüft; die vorgesehene Antwortvalidierung ist ausdrücklich einzurichten. Das SDK darf zusätzlich vor dem Versand prüfen, ersetzt aber keine Core-Prüfung.

CI prüft Vertragsgenerierung und Abwärtskompatibilität. Veröffentlichungen erfolgen kontrolliert mit festgelegten Versionen. Apps aktualisieren SDK-Abhängigkeiten bewusst; bestehende unterstützte x-App-Verträge dürfen nicht stillschweigend brechen. Dies erweitert nicht die Kompatibilität auf die reguläre Legacy-StüberlApp.

SDK und Dokumentation erteilen keine Rechte. Core prüft je Aufruf Identität, App-Berechtigungen und sichtbare Daten. Prozessisolation muss gesondert nachgewiesen werden; ein Guard oder eine Typdefinition isoliert keinen beliebigen App-Code.

### Barkeeper und WebSockets

WebSockets melden Änderungen wie neue Bestellungen, Zahlungsbestätigungen, Produktverfügbarkeit oder geänderte Bierdeckel. Buchungen und Zahlungen laufen weiterhin über die bestehende autorisierte HTTP-API.

Abonnements und Nachrichten sind nach Benutzer, App und erlaubtem Datenbereich zu begrenzen. Nach einem Verbindungsabbruch lädt die Oberfläche den aktuellen autorisierten Zustand neu; verpasste Ereignisse dürfen keine dauerhaft falsche Anzeige verursachen. Polling dient als Rückfall. Eine fehlende Echtzeitverbindung darf eine bereits gespeicherte Buchung nicht rückgängig machen.

Abnahmebeispiel: Gerät A bucht, während Gerät B offline ist. Nach Wiederverbindung zeigt B den aktuellen gespeicherten Stand ohne erneute Buchung.

### PDF- und Belegverarbeitung

PDF/OCR-Worker laufen als eigener Prozess mit begrenzter Parallelität, Speicherbedarf und Laufzeit. Große Belege dürfen die API und den Barkeeper nicht durch Arbeit im API-Prozess blockieren. Gemeinsame Host-Ressourcen bleiben bei der Kapazitätsplanung zu berücksichtigen.

Originale und fertige Dateien liegen dauerhaft in der Dateiablage. Auftrag, fachlicher Status, Ergebnisreferenz und stabiler Auftragsschlüssel liegen in PostgreSQL. Die Übergabe an BullMQ ist dauerhaft nachholbar, etwa über einen gemeinsam mit dem Auftrag gespeicherten Outbox-Eintrag. Nach Redis-Verlust müssen unerledigte Aufträge rekonstruiert werden können.

Jeder Verarbeitungsschritt muss wiederholbar sein, ohne doppelte Rechnungen, Buchungen oder widersprüchliche Ergebnisse zu erzeugen. Eine BullMQ-Job-ID allein ist kein dauerhafter fachlicher Doppelungsschutz. Wiederholungen, Zeitüberschreitungen und endgültig fehlgeschlagene Aufgaben werden sichtbar ausgewiesen.

Abnahmebeispiel: Ein Worker bricht nach dem Speichern einer PDF, aber vor der Bestätigung ab. Ein erneuter Versuch verwendet beziehungsweise vervollständigt dasselbe fachliche Ergebnis.

### Bestehende Finanzübergabe erhalten

Die PostgreSQL-Outbox/Inbox zwischen StüberlApp und KontorApp bleibt bestehen. Redis/BullMQ ersetzt diese Finanzübergabe nicht. Fachänderung und Outbox-Auftrag müssen gemeinsam gespeichert werden. Empfänger erkennen identische Wiederholungen an dauerhaft gespeicherten Schlüsseln; widersprüchliche Wiederholungen werden abgewiesen.

Beleg-, Forderungs-, Nachrichten- und Buchungsreferenzen sowie die fachliche Änderungshistorie bleiben dauerhaft nachvollziehbar. Winston unterstützt die Diagnose, ersetzt diese Nachweise aber nicht.

### Betriebsgrenzen und Ausfallverhalten

Polyrepo trennt Quellcode, Datenbankrollen begrenzen Datenzugriffe und eigene Prozesse begrenzen Ausfallauswirkungen. Keine dieser Maßnahmen ersetzt die jeweils anderen.

Der Tagesbetrieb bereits laufender Apps soll bei Ausfall der Control Plane weiterlaufen. Verwaltung und Updates dürfen deren ständige Erreichbarkeit nicht zum Erfordernis für jede Buchung machen. Lokale Autorisierungsprüfungen bleiben wirksam; Sicherheitsentscheidungen dürfen dabei nicht pauschal umgangen werden.

Winston bleibt zentraler Logger. Zusätzlich sind mindestens Warteschlangenlänge, fehlgeschlagene Aufträge, Alter des ältesten offenen Outbox-Eintrags und Verbindungsabbrüche zu beobachten. Diagnoseausgaben dürfen keine Zugangsdaten oder unnötigen Beleginhalte enthalten.

### Nachweis vor Fertigmeldung

Die neuen Zielbausteine gelten erst nach Implementierung und passenden Integrationsprüfungen als umgesetzt. Zu prüfen sind insbesondere Wiederanlauf nach Prozessabbruch, fehlendes Redis, unterbrochene WebSockets, doppelte Zustellung, unberechtigte Zugriffe und Ausfall der Control Plane. Aussagen zum produktiven Linux-Stand erfordern zusätzlich eine Prüfung der installierten Version und tatsächlich eingerichteten Rechte.

## Ergänzende Zielvorgaben: Vertrauensgrenzen, Uploads und Vorgangsverfolgung (23.12.2026)

Die folgenden Punkte sind vereinbart, aber durch ihre Aufnahme in den Bauplan noch nicht als implementiert nachgewiesen. Sie ergänzen die laufende Architekturarbeit.

### Vertrauenswürdige Apps und externe Erweiterungen

Core und ausdrücklich freigegebene First-Party-Apps dürfen im Hauptprozess laufen. Die Vertrauensklasse wird durch die vertrauenswürdige Installations-/Freigabepolitik festgelegt; ein Add-on darf sich diesen Status nicht selbst durch einen Manifestwert geben. Eine gültige Herkunftssignatur allein erteilt keine zusätzlichen Datenrechte.

Externe Erweiterungen laufen außerhalb des Core-Hauptprozesses und sprechen ausschließlich über definierte, versionierte HTTP-/IPC-Verträge mit Core. Sie erhalten weder Prisma-Clients noch Core-Datenbankzugänge, private Schlüssel oder uneingeschränkte Core-Serviceobjekte.

Worker-Threads können vertrauenswürdige CPU-Arbeit auslagern, sind aber keine ausreichende Sicherheitsisolation für nicht vertrauenswürdigen Code. Für externe Erweiterungen sind mindestens eigene eingeschränkte Prozesse oder Container mit begrenzten Dateisystem-, Netzwerk-, Ressourcen- und Dienstrechten erforderlich. Ein Child-Process mit denselben uneingeschränkten Betriebssystemrechten ist ebenfalls noch keine belastbare Sicherheitsgrenze.

Bei Deaktivierung einer Erweiterung werden ihre Fähigkeiten und HTTP-/IPC-Zugriffe widerrufen, ausstehende neue Aufträge gesperrt und die zugehörigen Prozesse kontrolliert beendet. Betriebssystem- und Containergrenzen sind getrennt von den API-Berechtigungen zu prüfen.

Abnahmebeispiel: Eine externe Erweiterung kann ihren freigegebenen Dienst aufrufen, erhält aber weder durch einen veränderten Dateipfad noch durch eine manipulierte IPC-Nachricht Zugriff auf fremde Belege oder eine direkte Datenbankverbindung.

### Upload-Prüfung vor OCR und PDF-Verarbeitung

Dateiendung und vom Client angegebener MIME-Typ gelten nicht als Inhaltsnachweis. Vor dem Aufruf eines OCR-/PDF-Parsers prüft der zuständige Upload-Dienst Dateigröße, erlaubten Typ und echte Dateisignatur (Magic Bytes). Eine widersprüchliche oder unbekannte Signatur wird abgewiesen beziehungsweise als nicht verarbeitbar isoliert; sie wird nicht probeweise an OCR weitergegeben.

Magic Bytes ersetzen keine vollständige Sicherheitsprüfung. Die weitere Verarbeitung erfolgt mit begrenzten Parsern und Limits für Seiten, Bildabmessungen, dekomprimierte Daten, Speicher und Zeit. Freigegebene Dateitypen bekommen ausdrücklich definierte Prüfregeln; ein erkanntes PDF ist nicht automatisch ein ungefährliches PDF.

Abnahmebeispiel: Eine als rechnung.pdf bezeichnete ausführbare Datei wird vor dem Worker-Aufruf abgewiesen. Ein gültiger Header mit anschließend beschädigtem Inhalt führt zu einem begrenzten Parserfehler und nicht zu einer ungeprüften Freigabe.

### Geplante Dateibereinigung und Orphan-Cleanup

Ein regelmäßiger Abgleich prüft beide Richtungen: gespeicherte Dateien ohne gültige Datenbankreferenz sowie Datenbankreferenzen auf fehlende Dateien. Er erfasst nur ausdrücklich verwaltete Ablagebereiche. Fremde Dateien und Inhalte außerhalb dieser Bereiche bleiben unberührt; symbolischen Links wird nicht nach außen gefolgt.

Bei nicht erreichbarer Datenbank, unvollständiger Sicht, nicht erreichbarem Speicher oder unklarer Zuordnung erfolgen keine Löschungen. Aktive Uploads, laufende Aufträge, Dateiversionen, Aufbewahrungsfristen und Löschsperren werden berücksichtigt. Referenzen sind unmittelbar vor einer zulässigen Bereinigung erneut zu prüfen, damit parallele Uploads keine falschen Waisen erzeugen.

Unzugeordnete Dateien werden zunächst mit Fundzeit, Grund und Referenz dokumentiert und nach einer definierten Schonfrist gegebenenfalls in einen geschützten Quarantänebereich verschoben. Endgültige Löschregeln und Fristen müssen vor Aktivierung ausdrücklich festgelegt sein; diese Vorgabe erteilt keine pauschale Löschfreigabe. Fehlende Dateien werden als Wiederherstellungs-/Integritätsproblem gemeldet; ihre Datenbankeinträge werden nicht automatisch entfernt.

Abnahmebeispiel: Ein Upload befindet sich zwischen temporärer Speicherung und Datenbankabschluss. Der Bereinigungslauf erkennt den laufenden Vorgang und löscht die Datei nicht. Bei Datenbankausfall protokolliert der Lauf den Abbruch ohne Dateiveränderung.

### Durchgängige technische Vorgangskennung

Jede eingehende Fastify-Anfrage erhält vor der Fachverarbeitung eine serverseitig erzeugte eindeutige technische correlationId/requestId. Core gibt sie als Request-Id zurück und übernimmt sie automatisch in den asynchronen Anfragekontext und in die zugehörigen Winston-Logs.

Ein beliebiger eingehender Request-Id-Header darf die interne Kennung nicht ungeprüft ersetzen. Externe Kennungen werden allenfalls begrenzt und validiert als separate Referenz erfasst. Eine Kennung ist weder Berechtigungsnachweis noch Geheimnis.

Bei Outbox-/BullMQ-Aufträgen wird die technische Ursprungskennung dauerhaft gespeichert und an Worker-/HTTP-/IPC-Verarbeitung weitergegeben. Wiederholungen behalten diese Ursprungsreferenz und erhalten zusätzlich eine eigene attemptId. Diagnosekontexte werden pro Anfrage beziehungsweise Auftrag getrennt geführt, damit parallele Vorgänge keine Kennungen vermischen.

Bestehende fachliche correlationId-, messageId- und Idempotenzfelder bleiben in ihrer Bedeutung erhalten. Die technische Anfragekennung darf insbesondere keinen bestehenden Idempotenzschlüssel ersetzen und keine fachliche Korrelation überschreiben. Wo bestehende correlationId-Felder bereits fachlich belegt sind, wird die technische Kennung separat als requestId/originRequestId gespeichert.

Abnahmebeispiel: Ein Belegupload, dessen Outbox-Versand und zwei PDF-Verarbeitungsversuche lassen sich über dieselbe originRequestId finden; die beiden Versuche bleiben über ihre attemptId unterscheidbar. Zwei gleichzeitige Uploads erhalten unterschiedliche technische Kennungen.
