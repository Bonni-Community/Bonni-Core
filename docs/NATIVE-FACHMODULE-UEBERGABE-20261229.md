# Native First-Party-Fachmodule · Übergabe am 29.12.2026

Diese Ergänzung ist ein unveröffentlichter Entwicklungsstand des vorhandenen Core-x-Quellcheckpoints v0.1.23. Es wurde keine neue Produkt-/DEV-Nummer vergeben, kein Host installiert und kein Vertrauen, Manifest oder Release neu signiert. Das Quelldelta ist zur gemeinsamen Prüfung mit der getrennten StüberlApp-x-Erweiterung vorbereitet.

## Herkunft und Dateiübergabe

- Ursprungsarchiv: `Bonni-Core-Update-Werkzeug-Managed-Quellstand-20261226.zip`.
- SHA-256: `2d56a6a1de8497ba249aea5fd0a82a500bde790d090148d3f6e6fd24b85de176`.
- Ursprüngliche Library-Datei-ID: `libfile_fde3_f-113feba9a5148191841542c02ff9941d_b28e40a0ca14819182a4c627e29f6d8c`.
- Arbeitsverzeichnis: `core-integration/CORE-QUELLCODE`.
- Übergabedateien: `verification/native-modules-20261229/patch-manifest.json`, `native-modules.patch`, `results.json` und die zugeordneten Prüfprotokolle.
- Das getrennte Delta-ZIP enthält ausschließlich die dort aufgezählten Quell-/Dokumentationsänderungen und Prüfnachweise, keine installierbare Distribution und keine Abhängigkeiten oder kompilierten Laufzeitdateien.

Das Manifest enthält je Quelldatei den ursprünglichen und neuen Hash. Bei neuen Dateien ist der ursprüngliche Hash `null`. Die Patchbasis ist das Unterverzeichnis `CORE-QUELLCODE` des Ursprungsarchivs. Der Quellpatch kann dort mit `patch -p1` geprüft werden; die Dateiübergabe ersetzt keinen regulären Build und keine spätere Freigabe.

## Verbindlicher API-Vertrag

`services.nativeModules` ist optional und nur für den bereits autorisierten First-Party-Prozesspfad vorhanden:

```ts
{
  contractVersion: 'bonni.native-modules/v1',
  register({ module: NestModuleOrDynamicModule, admission: CoreHttpRequestHandler }): void
}
```

Die App erhält ausschließlich den eingefrorenen Port. Die Loaderinterne Factory ist `createStagedNativeModuleRuntime` aus `apps/backend/src/platform/module-manager/loader/native-module-runtime.ts`. `activate()` und `dispose()` bleiben beim Loader. Die geteilten Typen und die Versionskonstante stehen in `packages/contracts/src/native-modules.ts` und werden durch das bestehende SDK-Reexport exportiert.

Der Host setzt auf den vorhandenen `nativeIngress`, `nativeModules` und dieselbe NestFactory. Er erzwingt weiterhin Origin-/Body-/RequestIdentity-/Datenbankgrenzen sowie `currentUserMiddleware` und `requireAuth`. Der App-Admissioncallback ergänzt Profil-/Modul-/Fach-/MFA-Rechte. Die bestätigten Facadefelder `user`, `account`, `auth` und `bonniIdentityVerified` werden auf den FastifyRequest übernommen. Der HTTP-Service liest den Akteur aus `request.user`, niemals aus dem JSON-Body. Die zugelassenen Controllerpfade liegen im eigenen `/api/apps|addons|plugins/<slug>`-Bereich; globale Nest-Eingriffe und Routenüberschneidungen werden zurückgewiesen.

Die Registrierung ist vor dem Hoststart begrenzt. Danach meldet sie `MODULE_NATIVE_RESTART_REQUIRED`. Widerruf sperrt neue Controllerarbeit sofort und wartet auf bereits laufende Arbeit. Vor dem Hoststart entfernt ein verworfener Start seinen Beitrag und die hinzugefügten Metadaten; nach Hostinitialisierung bleiben gesperrte Provider bis zum Neustart im Host. Die bestehenden App-Cleanup- und Neustartregeln bleiben erforderlich.

Fehlt der Port, soll die StüberlApp-x nur die neue Beschaffungsfunktion mit verständlicher Diagnose sperren und ihre vorhandenen Funktionen weiterführen. Es gibt keinen fachlichen Fallback durch neue Legacyhandler. App-Zod-Schemas, die daraus abgeleitete App-OpenAPI und der App-Client gehören in das App-Paket. Die Core-OpenAPI sammelt App-Schemas nicht automatisch ein; der Port selbst ist nicht serialisierbar.

## Tatsächlich ausgeführte Prüfungen

| Prüfung | Ergebnis | Nachweis |
| --- | --- | --- |
| Native-, HTTP-, Loader-Lifecycle- und SDK-Suite, 14 Testdateien, seriell | 89/89 bestanden | `native-regression-final.log` |
| Neue tatsächliche Nest-/Fastify-Portfälle einschließlich wiederverwendeter Modultypen und Zod beim Retry | 9/9 bestanden | `native-feature-final.log` |
| Bestehender Backend-Loader-Review | 6/6 bestanden | `backend-loader.log` |
| Backend-TypeScript, Seed-Typecheck und Runtime-Ressourcenkopie | Exit 0 | `backend-build-final.log` |
| TypeScript-Testquellen | Exit 0 | `test-types-final.log` |
| Contracts-, SDK-, HTTP- und API-TypeScript-Build sowie Prisma-Client-Erzeugung | Exit 0, vorbereitend ausgeführt | Befehle in `results.json`; kein nachträglich erfundenes Einzelprotokoll |

Der gemeinsame parallele Vorlauf scheiterte mit 85/86 Fällen beim vorhandenen Logger-Import mit `CORE_LOG_FILE_CHANGED`. Konkurrierende Prozesse bereinigten dieselbe technische Logdatei. Ohne Loggeränderung bestand der serielle Nachlauf zunächst mit 88/88 und nach Ergänzung eines weiteren fachlich sinnvollen Retryfalls mit 89/89. Die Protokolle des Vorlaufs bleiben erhalten. Der Retryfall belegte zunächst einen 503-Fehler durch verbliebene Guard-Metadaten; der Cleanup wurde korrigiert und derselbe Fall besteht jetzt. Im finalen Einzelmodullauf wird zusätzlich belegt, dass die ursprüngliche Zod-Antwortvalidierung nach Retry erhalten bleibt.

Die neuen HTTP-Tests verwenden echte Nest-/Fastify-Module, Dependency Injection, Guards/Interceptors, Zod-Pipes und HTTP-Injection. Nur ihre Authentifizierungs- und Datenbankadapter sind synthetisch. Sie weisen keinen Produktivlogin, keine reale Hub-/Finanztransaktion und keine produktive Beschaffungsdatenbank nach. Die App-Prüfungen werden getrennt im App-Paket dokumentiert. Es wurde weder ein zweiter Listener noch ein neuer Dispatcher für Fachlogik eingerichtet.

## Offene Freigabegrenzen

Ein bearbeitbarer `main`-Zweig und seine Git-Historie sind in diesem Archiv nicht verfügbar. Ein tatsächlicher aktueller main-/x-Abgleich bleibt deshalb offen. `docs/typescript-sync.json`, `migration/typescript`, die ursprünglichen Vertrauens-/Integritätsdateien, Paketversionen und Lockdatei wurden nicht für einen vorgetäuschten Abgleich oder eine Freigabe verändert. Die Erhaltungsprüfung und ihre Dateizahlen stehen im Patchmanifest.

Die alten bereits erledigten zwei Stüberl-Core-Prüfungen aus Version 15 werden durch diese Änderung nicht wieder geöffnet. Die dort dokumentierten 520 Prüfungen und 17 Core-RPC-Fälle bleiben ihre historischen Nachweise. Für eine Veröffentlichung sind die reguläre Produktversionierung, der aktuelle Zweigabgleich, die passende App-/Host-Installation und die ausdrückliche Freigabe getrennt durchzuführen. Diese Übergabe ist dafür eine prüfbare Quellbasis.
