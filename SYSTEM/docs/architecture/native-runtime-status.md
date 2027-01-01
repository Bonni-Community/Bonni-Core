# Native Runtime-Statusdomäne

Die bisherige Runtime-Statusdomäne besitzt ein natives Nest-Modul mit injizierter
Zustandsquelle und Service, Zod-DTOs und Antwortvalidierung. Der Runtime-Router
wurde entfernt. Die bisherigen fachlichen Funktionen und das Frontend bleiben
unverändert.

| URL | Fachquelle | Ergebnis |
| --- | --- | --- |
| `/api/runtime` | `getRuntimeLiveStatus` | Liveness, 200 |
| `/api/runtime/slot` | `getSystemRuntimeConfig` | `{ ok: true, runtime }`, 200; `startedAt` bleibt eine ISO-Zeichenfolge im JSON |
| `/api/runtime/ready` | `getRuntimeReadyStatus` | 200/503 gemäß bestehendem `ok` |
| `/api/runtime/notlauf` | `getRuntimeJsonFallbackStatus` | 200/503 gemäß bestehendem `ok` |
| `/api/system/runtime` | `getRuntimeLiveStatus` | bestehender öffentlicher Liveness-Alias |
| `/api/system/runtime/ready` | `getRuntimeReadyStatus` | bestehender öffentlicher Readiness-Alias |

Die Admin-Unterpfade `/api/system/runtime/status`, `/modules` und
`/compatibility` behalten ihren bisherigen getrennten Router und dessen
Authentifizierungs-/SYSTEM_ADMIN-Prüfungen. Es entstehen keine neuen
Slot-/Notlauf-Aliase unter `/api/system/runtime`.

Die sechs Statusrouten bleiben öffentliche GET-/HEAD-Lesezugänge. Der vorhandene
Origin-, Authentifizierungs- und Datenbankkontext jedes Listeners bleibt vor den
nativen Controllern erfasst. Der Notlauf behält seine globale Schreibsperre;
Candidate-Probes behalten den bisherigen URL- und Methodenschutz. Fehlerstatus,
Fehlermeldungen, Details und `Cache-Control: no-store` entsprechen dem bisherigen
Fehlerhandler. Ungültige Dienstantworten werden mit einem begrenzten 500-Fehler
abgewiesen.

Die bisherigen Runtime-Schemas wurden unverändert aus `api.ts` nach
`packages/contracts/src/runtime-status.ts` übernommen und weiter reexportiert.
Zusätzlich wird der Slot-JSON-Vertrag aus derselben Runtime-Identität abgeleitet.
OpenAPI und SDK bieten die vier kanonischen Routen und die zwei vorhandenen
Aliase additiv an; vorhandene SDK-Methoden bleiben erhalten.

`tests/native-runtime-status.test.ts` vergleicht den neuen HTTP-Pfad mit einer
nur im Test eingefrorenen Referenz der alten Handler. Die reale Abnahme aller
drei Listener erfolgt über `tests/fixtures/runtime-status-acceptance.ts` im
vollständigen Core-/PostgreSQL-Integrationstest. Konkrete Prüfergebnisse werden
im Abschlussprotokoll des Arbeitsstands erfasst; diese Beschreibung allein ist
keine Betriebsfreigabe.
