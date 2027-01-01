# Bonni Core – fortgesetzter Backend-Umbau

Stand: 24. Dezember 2026. **Unveröffentlichter Quellcheckpoint; kein Installationspaket und keine vollständige Architekturabnahme.**

Der neueste gesicherte Core-/Capture-Arbeitsstand wurde wiederhergestellt und mit dem vorhandenen Implementierungszweig zusammengeführt. Darauf wurden die Bereitschafts- und Updateprüfungen nativ portiert, der begrenzte Capture-Dokumentzugang ergänzt und die Stop-Grenzen laufender Modulaufgaben verbessert. Frontend und bestehende Schnittstellen bleiben erhalten.

## Wiedergefundene Quellen

| Quelle | Nachweis |
| --- | --- |
| Core-Basis `x` | `a08607c71f607a81c3822acc9c98735e7a3fbfd3` |
| Vorhandener Implementierungszweig | `f090e2f2c9e863d22eddbc43e29273d440490c09` |
| Gesichertes Arbeitsarchiv vom 24.12. | Capture/Kontor-Quellen und Core-Patch zum deklarierten lokalen Checkpoint `5b00443bf385aae1274056ef10ef90684d0cd928` |
| Geprüfter Originalpatch | SHA-256 `36aa779c61fde0336ae016585ac5304822bb0da598c4d534f36fd7dc54250b0a` |
| Lokale Wiederherstellung | `060a1f1` |
| Zusammengeführter Ausgangsstand | `67fccd5` |
| Neuer geprüfter Codecheckpoint | `bc29c38570b74ef3a57b1ef2bf8e3c03cd3ab358` |

Die Suche umfasste aktuelle GitHub-Branches, Commits, Pull Requests und Actions-Artefakte, gespeicherte Dateien sowie die verfügbaren lokalen Arbeitsordner. Die später am 24.12. gegen 10:21 UTC im früheren Chat berichtete zusätzliche Umsetzung wurde als jüngerer Quellstand nicht wiedergefunden. Sie wurde deshalb nicht ungeprüft als vorhandener Code übernommen.

Die ursprüngliche JS-Linie und die bisherige TS-Herkunftsreferenz bleiben getrennt. Das Produkt heißt **Bonni Core**; interne Branch-, Paket- und Vertragskennungen bleiben erhalten, soweit vorhandene Aufrufer sie benötigen. Die OpenAPI-Dokumentation trägt den Titel **Bonni Core API**.

## Umgesetzte Änderungen

| Bereich | Ergebnis |
| --- | --- |
| Native Runtime-Domäne | `/api/health/ready`, `/api/health/local-update-ready` und `/api/health/update-probe` verwenden native Nest-Controller, injizierte Services und Zod-DTOs. Die alten fachlichen Routerhandler sind entfernt |
| Bestehende Health-Verträge | Antworten, 200-/503-Entscheidungen, degradierter JSON-Notlauf, strikte Update-Promotion, Modulfehler, HEAD, Groß-/Kleinschreibung und abschließender Slash erhalten |
| SDK/OpenAPI | Gemeinsame Zod-Schemas für vollständigen Bereitschafts-, Fallback- und Modulzustand; neue SDK-Aufrufe lesen auch dokumentierte 503-Antworten. Ungültige Antworten werden zurückgehalten |
| Schutzketten | Plattform, lokales System und Notlauf behalten ihren bestehenden Ingress mit Origin-, Datenbank- und gegebenenfalls Probe-/Schreibschutz |
| Dokumentzugang | Optionales `backgroundPdfJobs.invokeDocuments` leitet ausschließlich über den tatsächlichen staged Core-Moduldienst an Capture weiter. Verfügbarkeit verlangt eine passende Verbrauchsdeklaration |
| Dokumentrechte und Datenformate | Gemeinsame Capture-Zod-Verträge bleiben maßgeblich; fremde Autoritätsreferenzen werden abgewiesen. Core prüft Sitzung, Rechte und Mandant erneut. Deaktivierte Anbieter oder Aufrufer können kein spätes Ergebnis übernehmen |
| Modulstop | Begonnene Publikationen, Zustellungen einschließlich abschließendem Datenbankcommit, zeitgesteuerte Wiederholungen und später gestartete Zustellarbeit werden abgewartet. Neue Arbeit wird sofort gesperrt |
| Fehler beim Modulstart | Auch Registrierungsfehler warten auf PDF-Cleanup. Schlägt bereits die PDF-Initialisierung fehl, werden zuvor gestagte Core-Dienste aufgeräumt |
| Request-Kennung | `Request-Id` und der bestehende `X-Request-Id`-Alias liefern dieselbe servergenerierte Kennung. Ein eingehender Client-Header ersetzt sie nicht |
| Gemeinsame Zod-Laufzeit | Backend, Verträge, Nest-Integration und Capture verwenden dieselbe vorhandene Version 4.4.3. Andere Abhängigkeitsversionen wurden erhalten |

Der neue Dokumentadapter ergänzt keinen Parser-Socket und keinen direkten Capture-Hostzugang im Core. Er erteilt keine eigene Autorität und umgeht keine Manifestdeklaration. Kontor behält Belegversionen, Originale, fachliche Zuordnung, Audit und Buchungsentscheidungen.

## Frisch ausgeführte Prüfungen

| Prüfung | Ergebnis |
| --- | --- |
| Saubere Installation aus dem Lockfile | Bestanden |
| Vollständiger Build einschließlich Frontend | Bestanden |
| Workspace- und Test-Typprüfung | Bestanden |
| Isolierter signierter Teststart und Ablehnung veränderter Laufzeitdateien | In Unit- und Integrationslauf bestanden; ausschließlich temporäre Testidentität |
| Core-Unit-Suite | 435 Fälle: **434 bestanden, 1 ausdrücklicher Umgebungs-Skip**, kein Fehler |
| Frontend | **337/337 bestanden** |
| PostgreSQL-Spiegeljournal | **15/15 bestanden** |
| Ausgewählte Backend-Regressionsprüfungen | **70/70 bestanden** |
| Neue Loader-Fehlerpfade | **3/3 bestanden** |
| Abschließende gezielte Vertrags-/Gate-/Drain-Prüfungen | **14/14 bestanden** |
| Reale HTTP-/PostgreSQL-/Chromium-Integration | Bestanden: Anmeldung, Berechtigungen, Sitzungswiderruf, normale Bedienabläufe und lokale/Notlauf-Grenzen |
| Neue Gate-Abnahme | Bestanden auf Plattform, lokalem System und Notlauf sowie einem separat gestarteten Candidate-Prozess einschließlich vorgeschalteter Probe-Sperre |
| Statisches Inventar und Typaudit | Bestanden; keine Behauptung, dass dadurch jede alte Fachdomäne nativ oder jeder historische JS-Bestand vollständig typisiert wäre |
| TS-Herkunftsdateien unabhängig gegen Hashmanifest geprüft | **Alle 1.727 Dateien bytegleich** |
| Frontend gegenüber zusammengeführtem Ausgangsstand `67fccd5` | **Keine geänderte Datei** |

Die einzige ausgelassene Unit-Prüfung benötigt einen privaten AF_UNIX-Listener, dessen Bindung diese Umgebung verweigert. Das ist kein bestandener Linux-Socket-Nachweis. Tatsächlicher Containerbetrieb und die externe Agent-/Redis-/Capture-Gesamtabnahme wurden hier nicht nachgeholt.

Nach der rein benennenden OpenAPI-Titeländerung wurden die Verträge neu gebaut und die betroffenen Vertrags-/SDK-/Gate-Prüfungen zusammen mit den Drain-Regressionen erneut ausgeführt. Die Source- und Laufzeit-Schutzprüfungen wurden dafür nicht abgeschaltet. Der Codecheckpoint enthält diese abschließende Benennung.

Die neuen Protokolle stehen unter `docs/verification/core-native-continuation-20261224`. Frühere eingecheckte Prüfberichte wurden nach dem Sichern der neuen Ergebnisse wieder auf ihren ursprünglichen Inhalt zurückgesetzt; sie wurden nicht nachträglich als neue Prüfergebnisse umgeschrieben.

## Weiterhin offene Grenzen

1. **Gesamtarchitektur:** Weitere Identity-, Speicher-, Verwaltungs- und App-Domänen verwenden noch Adapter. Dauerhafte Echtzeitrevisionen, gemeinsame Outbox und allgemeine Isolation externer Add-ons bleiben gesonderte Ausbauschritte.
2. **Kontor-Verbund:** Das gesicherte Kontor deklariert Capture `documents` noch nicht als Verbraucher. Bei aktivierter Redis-Queue erwartet es zusätzlich `registerProcessor`, `runRegistered` und `resume`; diese dauerhafte Prozessorfähigkeit bietet der Core noch nicht an. Der optionale Dokumentadapter ist keine fertige Inbox-/Queue-Integration.
3. **Finanz-Wiederabgleich:** Die im bisherigen Bericht beschriebene Behandlung abgelaufener Finanzzustellungen wurde in diesem Schritt nicht umgebaut. Die bestehenden Outbox-/Inbox-Daten und Vertragszustände bleiben erhalten.
4. **Betriebsabnahme:** Private Linux-Sockets, reale Containergrenzen, Redis/BullMQ und Agent-Wartung einschließlich Wiederaufnahme müssen im tatsächlich verbundenen Verbund geprüft werden.
5. **Historische Git-Nachweise:** `verify:baseline` und `sync:check` scheitern weiterhin an nicht verfügbaren historischen Commitobjekten. Die separaten Datei-Hashprüfungen bestehen; sie ersetzen den Git-Herkunftsnachweis nicht.
6. **Alter Versionsprüfer:** `verify:port` erwartet weiterhin `0.1.22-x-DEV…`, während der vorhandene Paketstand 0.1.23 lautet. Dieser Prüfer wurde in dieser Fortsetzung nicht angepasst.

Der vollständige allgemeine `check`-Status wird deshalb **nicht als grün** ausgegeben. Die genannten Funktionen, Builds und Integrationen bestehen; die offenen Architektur- und Herkunftspunkte bleiben sichtbar.

## Gesicherter Quellstand

Der Checkpoint enthält einen binären Git-Patch gegen die belegte Basis und ein inkrementelles Git-Bundle mit den lokalen Weiterentwicklungscommits, dazu Metadaten und Prüfprotokolle. Die exakten abschließenden Commit- und Baumkennungen sowie die Wiederherstellungsprüfung stehen in `CHECKPOINT.json` des Archivs.

Der Code bleibt im lokalen Repository auf `work/core-native-20261224`. Es erfolgten kein GitHub-Push, keine Veröffentlichung und keine Installation auf der laufenden Linux-Umgebung. Eine spätere Veröffentlichung wird wie vereinbart anhand des konkreten Standes und Umfangs mit Mario besprochen und ausdrücklich freigegeben.
