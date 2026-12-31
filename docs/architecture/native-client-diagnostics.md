# Native Clientdiagnose

Die beiden bestehenden Diagnose-POSTs verwenden native Nest-Controller,
injizierte Services, gemeinsame Zod-Verträge und Antwortvalidierung. Die alten
Handler sind entfernt. Es gibt keine Änderung an den Frontendquellen.

| Vertrag | Erhaltenes Verhalten |
| --- | --- |
| `POST /api/debug/client-log` | Anonym möglich, bisherige Defaults, unbekannte Felder entfernt, 202 `{ ok: true }`. Ungültige bekannte Feldwerte behalten den bisherigen redaktierten 500-Fehlervertrag. |
| `POST /api/debug/operations` | Nur Plattform, verifizierte Identität und bisheriger App-Zugriff. Prüfreihenfolge: 401, Grundprüfung 400, App-Rechte 403, Zahlengrenzen 400, Rate-Limit 429. Erfolg 202. |
| Lokal / Notlauf | Client-Log bleibt vorhanden; Operations bleibt 404. Die globale Notlauf-Schreibsperre bleibt vorgeschaltet. |

Die Operations-Pipe validiert zuerst den grundlegenden Envelope. Nach dem
Rechtevergleich prüft derselbe aus gemeinsamen Feldern abgeleitete Vertrag
die Zahlengrenzen. Dadurch wird kein alter 403 durch ein vorgezogenes 400
ersetzt. Bestehende gebrochene Zahlenwerte bleiben erlaubt; die alten Grenzen
und die Grenze von 600 Meldungen je Konto und Minute bleiben bestehen.

Die gemeinsame HTTP-Eingangskette führt zuerst Herkunftsschutz, begrenztes
Body-Lesen und die bisherige Authentifizierung aus. Erst danach erhält
FastifyRequest.body den bereits eingelesenen Body für Nest `@Body`. Ein
gleichnamiges JSON-Feld kann den serverseitigen Verifikationsmarker auf dem
rohen Request nicht setzen. Der Operations-Guard verlangt sowohl diesen Marker
als auch die bestehende Identität im Anfragekontext.

OpenAPI dokumentiert die bestehenden 202-Antworten, JSON-Body-Verträge und
Operations-Fehlercodes. Die zwei additiven SDK-Methoden verwenden dieselben
Schemas; vorhandene GETs und das bodylose Socket-Ticket bleiben unverändert.
Der SDK prüft seine eigenen Eingaben vor dem Versand. Dies ändert nicht den
erhaltenen HTTP-Fehlervertrag für bisherige direkte Verbraucher.

Nachweise: `native-client-diagnostics.test.ts`, `native-body-ingress.test.ts`
und `client-diagnostics-sdk.test.ts`; Gesamtprüfungen im datierten
Fertigstellungsnachweis. Herkunft, Limits, gefälschter Authmarker, alte
Fehlerformen, Reihenfolge, Bruchzahlen und Local-404 sind ausdrücklich geprüft.
