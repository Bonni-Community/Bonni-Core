# Bonni Core · native First-Party-Fachmodule

Stand: 29.12.2026, Europe/Berlin. Unveröffentlichte additive Änderung zum vorhandenen Core-Quellcheckpoint v0.1.23. Keine Release-/DEV-Freigabe, Produktionsinstallation oder neue Signatur. Der vorhandene main-Abgleich und `migration/typescript` bleiben unverändert; ein bearbeitbarer main-Zweig ist in diesem Quellimport nicht enthalten.

Bonni Core kann freigegebene First-Party-Apps vor dem Start als echte Nest-Module in den vorhandenen Host aufnehmen. Die Apps verwenden native Controller, injizierte Services und eigene gemeinsame Zod-Verträge. Bestehende App-Router laufen mit ihrem bisherigen Vertrag weiter.

## Anlass und Verhalten

Der Host besaß bereits `nativeModules`, den begrenzten nativen Admissionpfad und echte eingebaute Nest-Module. Der App-Loader bot bislang nur die funktionale HTTP-Oberfläche an. Deren generierte Nest-Hüllen sind keine fachlich native Migration. Der zusätzliche optionale Port verbindet First-Party-Apps unmittelbar mit der bestehenden NestFactory-Initialisierung. Er erzeugt weder einen zweiten HTTP-Server noch einen fachlichen Aufruf über den alten Request-/Response-Dispatcher.

`services.nativeModules` wird ausschließlich im bereits authentifiziert und gegen das unveränderliche Ausführungsabbild geprüften First-Party-Loaderzweig bereitgestellt. Isolierte Erweiterungen erhalten ihn nicht. Module ohne den Port und alte Apps behalten ihren bisherigen Betrieb. Eine neue App-Funktion soll bei fehlendem Port nur ihren eigenen Funktionsumfang mit einer verständlichen Diagnose sperren; sie darf ihre Fachlogik nicht ersatzweise in einen neuen Legacy-Handler legen.

## Vertrag und Verwendung

Der Vertrag ist eine prozessinterne Capability, kein JSON- oder HTTP-Endpunkt:

```ts
type NativeModulesPort<TModule, TAdmission> = Readonly<{
  contractVersion: 'bonni.native-modules/v1';
  register(input: { module: TModule; admission: TAdmission }): void;
}>;
```

`TModule` ist ein echtes Nest-`DynamicModule` oder eine Nest-Modulklasse. `TAdmission` ist der vorhandene Core-HTTP-Admissioncallback `(req, res, next)`. Der Vertragstyp und die Versionskonstante werden in `packages/contracts/src/native-modules.ts` gepflegt und durch `@bonni/sdk` exportiert. Generische Typen verhindern eine Nest-Laufzeitabhängigkeit im allgemeinen HTTP-SDK.

Die App erhält ausschließlich das unveränderliche `runtime`-Portobjekt. Aktivierung, Widerruf, Hostoberfläche und Drain bleiben beim Loader. Die interne Factory für Hosttests heißt `createStagedNativeModuleRuntime(surface, moduleKey, legacyRouter, hostAdmission)` in `apps/backend/src/platform/module-manager/loader/native-module-runtime.ts`. Ihre Methoden `activate` und `dispose` sind keine App-Capabilities.

Controller deklarieren ihren vollständigen eigenen API-Prefix, beispielsweise `/api/apps/stueberlapp/purchases`. Der Host liest die tatsächlich verwendeten Nest-Metadaten einschließlich importierter Module. Fremde Prefixe, doppelte Routen und bestehende gleichnamige Legacy-Routen werden zurückgewiesen. Globale Nest-Module und globale `APP_GUARD`-/`APP_INTERCEPTOR`-/`APP_FILTER`-/`APP_PIPE`-Provider werden nicht zugelassen. V1 unterstützt einzelne Stringpfade und die üblichen konkreten HTTP-Methoden; Forwardrefs, Promise-Imports, wildcard-/Arraypfade oder weitere Routerpräfix-Abstraktionen sind kein unterstützter Registrierungsweg.

Die App-Prüfung ergänzt ausschließlich Admission: App-/Profil-/Modul-/Fachrechte und erforderliche MFA-Prüfung. Geschäftslogik gehört in den Nest-Service. Der Host führt zusätzlich seine bestehende `currentUserMiddleware` und `requireAuth` aus. Die gemeinsam bereits vorhandenen Origin-, Body-, Datenbank- und Request-Id-Grenzen bleiben vorgeschaltet.

Nach erfolgreicher Admission übernimmt der HTTP-Host nur `user`, `account`, `auth` und `bonniIdentityVerified` aus der autorisierten Facade auf den FastifyRequest. Gleichnamige JSON-Felder werden niemals als Identität verwendet. Das native `request.raw` und der bestätigte RequestIdentity-/Datenbank-AsyncLocalStorage-Kontext gehören weiterhin zum selben Request. Fachservices dürfen keinen Akteur aus Nutzdaten oder einem frei gesetzten Rollenheader akzeptieren.

## Lebenszyklus und Wiederherstellung

Registrierte Module sind zunächst inaktiv. Der bestehende Loader aktiviert sie zusammen mit seinen übrigen Fähigkeiten beim Publish-Commit. Scheitert oder veraltet ein Startversuch davor, entfernt der Cleanup die noch nicht initialisierten Nest-Beiträge und stellt die vorherigen Controller-Metadaten wieder her. Dadurch kann derselbe importierte Modultyp vor dem Hoststart erneut registriert werden. Bei Deaktivierung sperrt der Host neue Zugänge synchron und wartet auf bereits zugelassene Controllerarbeit, bevor der vorhandene Loadercleanup abgeschlossen wird. Die älteren Cleanup-/Neustart-Fences bleiben erhalten.

`createNestApplication` versiegelt die Beitragsmenge vor dem Erstellen der Hostinstanz. Eine neue Route nach diesem Zeitpunkt scheitert mit `MODULE_NATIVE_RESTART_REQUIRED`; nach Aktivierung oder Widerruf bleibt die Registrierungs-Capability geschlossen. Es gibt keine Hotroute-Registrierung und keine zusätzliche Listenerinstanz. Bereits initialisierte deaktivierte Nest-Provider verbleiben in der Hostinstanz bis zum Neustart; ihre HTTP-Methoden bleiben geschlossen. Die App muss ihre eigenen Hintergrundfähigkeiten über den bestehenden Cleanup freigeben. Änderungen eines bereits geladenen First-Party-Pakets erfordern weiterhin den bestehenden sauberen Prozessneustart.

Es entstehen keine neuen Tabellen, Datenbankrollen, Finanzbuchungen oder Bestandsbewegungen durch diesen Port. Die konkrete App nutzt weiterhin die freigegebenen Core-/Hub-Datenbank- und Transaktionsports.

## Zod, OpenAPI und SDK

Der Port führt keine konkurrierende Datenquelle ein. Jede App-Fachdomäne pflegt ihre Ein-/Ausgabe-Zod-Schemas im eigenen versionierten Vertragspaket, bindet sie über DTOs und Antwortvalidierung ein und leitet daraus OpenAPI und Client ab. Die allgemeine Core-Spezifikation sammelt App-Schemas nicht automatisch ein. Eine App kann ihre eigene daraus erzeugte Spezifikation über einen ausdrücklich geschützten nativen Endpunkt bereitstellen. Die prozessinternen Modul-/Callbackobjekte werden nicht als serialisierbare OpenAPI-Payload ausgegeben.

## Prüfungen und Grenzen

`tests/native-feature-modules.test.ts` führt neun neue echte Nest-/Fastifyfälle aus: native DI ohne Fachdispatcher; bestätigter Actor und async Identitäts-/DB-Kontext; Origin-/Body-/Auth-/Apprechtsschutz; echte Zod-Ein-/Ausgabeprüfung; inaktiver Start und sofortiger Widerruf mit Drain; Entfernen unveröffentlichter Beiträge; erneuter Start mit derselben Modultypinstanz nach Abbruch; Prefix-/Kollisions-/Globalprovider-Abweisung; Restartpflicht nach Hostinitialisierung sowie asynchroner Admissionfehler. Authentifizierungs- und Datenbankadapter dieses Tests sind ausdrücklich synthetisch. Drei weitere Fälle prüfen die Einbindung in den tatsächlichen Loader-Lebenszyklus, dessen Datenbank-/Vertrauensadapter kontrolliert ersetzt sind. Der finale gezielte Native-/Lifecycle-/SDK-Lauf besteht mit 89/89 Fällen; sechs bestehende Backend-Loaderfälle bestehen ebenfalls. Der abschließende Einzelmodullauf prüft auch nach einem Retry die erhaltene Zod-Antwortvalidierung (9/9). Die Ergebnisdatei unter `verification/native-modules-20261229` ordnet die Befehle und tatsächlichen Grenzen zu.

Diese Abnahme ist keine Prüfung einer konkreten Einkaufsfunktion, kein Produktivlogin, kein Datenbank-/Finanz-/Hub-Ende-zu-Ende-Nachweis und keine Linux-Installation. Die frühere eigenständige Stüberl-Core-RPC-Abnahme wird durch diesen neuen Hoststand weder ersetzt noch rückwirkend als unvollständig bezeichnet. Die unveränderten Herkunfts- und alten Prüfstände bleiben nachvollziehbar.
