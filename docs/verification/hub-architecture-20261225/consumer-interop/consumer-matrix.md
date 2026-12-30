# Hub – geprüfte Verbraucherverbindungen

Quellen: `sources/Bonni-Apps-Entwicklungsprojekte-20261221.zip`, `sources/Hub-v0.0.1-UNSIGNED-Vorbereitung-20261221.zip` und Core-Commit `c83362d2156aa169f3baed7df6bd5a67e8fe3dee`. Nur Quellenprüfung; keine Runtime- oder Betriebsabnahme. Die Apps wurden unverändert unter `app-reference/` ausgepackt. Die gemeinsamen und drei projektspezifischen AGENTS-Regeln wurden gelesen.

| Verbraucher | Quellstand | Ports | Wichtige Anforderungen |
| --- | --- | --- | --- |
| StüberlApp | 0.2.2-x-DEV41+a | products/v2, inventory/v1 | get/list/create/update/archive/**restore**/history/subscribe zwingend; Core connectionState/confirmStorageReady separat; bestätigte Lagerübernahme und lokale Outbox erhalten |
| HocketApp | 0.2.1+a-DEV.29 | products/v2, inventory/v1 | get/list/listStockItems/subscribe; seitenweises vollständiges Lesen, bestätigte Produkt-/Bestands-IDs, externe Verfügbarkeit, transaktionale Lagerkoordination |
| WorksApp | 0.0.1+a-DEV56 | products/v2, tree/v1, inventory/v1 | get/getStockItem/list/listStockItems/moveStockItem/subscribe; Baum snapshot/command/subscribe; Material-, Kalender-/Gerätereservierungen und Kraftstoff gemeinsam buchen |

Die Hub-Vorbereitung ist `addon.hub` v0.0.1 und hängt nur von `core.hub-provider`, `core.hub-tree-provider` und `core.hub-inventory-provider` ab. Sie stellt Produkte, Baum, gemeinsames Lager und Assetreservierungen bereit. Ein Hub-Umbau darf keine Abhängigkeit von StüberlApp oder den anderen Verbrauchern einführen. Die App-Metadaten `standalone:false` betreffen die App-Laufzeit im Core und begründen keine umgekehrte Hub-Abhängigkeit.

## Erhaltung des bestehenden Vertrags

- Stüberl verlangt `restore()` als verfügbare Funktion schon beim Binden. Die alten Hocket-/Works-Produktevertragssnapshots enthalten diese Erweiterung noch nicht; ihre Teilmenge bleibt gültig.
- Das aktuelle Hub-Inventar erweitert ältere App-Snapshots um `manage`, `ledgerSequence`, konkrete Geräte (`stockItemId`) und Claimzwecke. Ältere Aufrufe ohne neue Felder bleiben gültig; neue Antwortfelder bleiben erhalten. Keine gemeinsame Zwangsaktualisierung der Apps.
- Core-eigene Methoden (`connectionState`, `confirmStorageReady`, `mode`, `configure`, `confirmReady`) sind Brokerfunktionen und keine neuen Hub-Provideroperationen.
- Produkt-/StockItem-Antworten verwenden IDs, boolesches active, ganzzahlige Revisionen, ISO-Zeitstrings und **Dezimalstrings**. Works erwartet beim Fahrzeugbestand exakt quantity `"1"`; eine pauschale Ausgabe `"1.000000"` bricht das bestehende Verhalten.
- Hocket liest Seiten bis100 Einträge, maximal10000 Gesamtobjekte, keine doppelten IDs/zyklischen Cursor. Es rechnet sechs Dezimalstellen exakt und lehnt JS-Zahlen oder Exponenten als Hub-Mengen ab. Die Projektion darf einen ursprünglichen Bestand nicht durch App-Metadaten überschreiben.
- `hub.products.changed/v2` ist ein Invalidierungsfeed mit changed/resync/unavailable. Abonnements bestehen bereits vor dem ersten Lesen; verspätete/cross-generation Antworten dürfen keine neueren Ansichten überschreiben. Tree-/Inventory-Abonnements akzeptieren weiterhin argumentlose Listener.
- Die bestehende Idempotenz-/Revisionserhaltung umfasst Produktmutationen, Baumkommandos und Lagerintents. Core liefert sourceInstanceId/sourceModule/actorAccountId/assertActive außerhalb des Nutzinputs. Keine neue DTO-Koerzierung, keine aus dem Body übernommene Identität.
- Lagerprepare/finish bleibt eine dauerhafte Zwei-Phasen-Koordination: PREPARED → COMMITTED oder ABORTED. Verlorene Antworten dürfen keine doppelte Entnahme verursachen; eine gespeicherte lokale Buchung bleibt bis zur Bestätigung PENDING. Recovery darf eigene bereits vorbereitete Intents per finish ohne aktuelle Benutzeranmeldung abschließen; neue schreibende Operationen brauchen weiter verifizierte Identität.
- Bestehende Reservationsrechte von Works sind enger als stock.write: keine Bestandsänderungen, nur erlaubte eigene Kalenderclaims. Core prüft zusätzlich Kundenzugang und Netzwerkherkunft. Erweiterte Kontextfelder dürfen durch eine neue Schicht nicht entfernt werden.
- Hub-Ausfall und 401/403 lösen keinen lokalen Bestands-/Identitätsfallback aus. Bestehende lokale Modi und eine ausdrücklich bestätigte Umstellung bleiben erhalten. Bereits gemeinsam geführte Bestände werden nicht still in lokale Daten zurückkopiert.

## Geeignete echte Regressionen gegen die neue Hub-Laufzeit

1. Den echten Core-Products-Registry-Port mit dem neuen Hub-Provider verbinden und Stüberls `createStueberlHubConnection` vollständig binden. create/get/archive/restore/history/revision prüfen, Core-readiness-Methoden erhalten, Änderung führt zu changeToken-Invalidierung; fehlendes Recht bleibt403.
2. Hockets echten `HubWarehouseCatalog` mit mehr als100 Produkten/StockItems gegen den neuen Provider lesen lassen; IDs, Mengen, Cursor und Inventar.externalAvailable prüfen. Hub-Ausfall,403 und Änderung während einer Seite verhindern einen Ersatzbestand oder inkonsistente Projektion.
3. Works `HubGateway` und `TreeGateway` an den neuen Products-/Treeprovider anbinden: DEVICE mit genau einem Stück, reale StockItem-/Group-/Area-Eltern, Verschieben mit expectedRevision, verbotener Zyklus, Archivierung und Wiederholung desselben operationId.
4. Diesel-/Materialentnahme mit dem neuen Inventoryprovider:100l →74.875l, Wiederholung bleibt74.875, Storno einmalig zurück100. Verlorene finish-Antwort, verlorene lokale Commitantwort und kompletter Prozessneustart dürfen keine zweite Buchung ergeben.
5. Fremde Hocket-Reservierung schützt90 von100l vor Works-Entnahme; Works-eigene und fremde Gerätekalenderclaims, BUFFER/SERVICE/QUARANTINED/HELD/RESERVED dürfen nicht durch Mengenbuchung oder Inventur gelöscht werden.
6. Eine Sperre in prepare/invoke offenhalten, Hub deaktivieren und danach die Arbeit freigeben. Alle neuen Zugriffe scheitern, keine verspätete Mutation/Veröffentlichung, neue Hub-Generation erhält keine alten Listener.
7. Hub ohne installierte Verbraucher registrieren und starten; nur seine sechs zugelassenen Delegates verwenden (`product`, `productComponent`, `stockItem`, `mutation`, `treeRecord`, `inventoryRecord`), kein fremdes Prisma/Core-Delegate, kein zusätzlicher Listener.

## Tatsächlich gelesene Schlüsseldateien

- `StueberlApp/manifest.ts`; `backend/src/system/core/hub-products.service.ts`; `backend/src/runtime/hub-products.contract.ts`; `backend/src/system/inventory/shared-stock.ts`; `backend/src/registerFeatureModule.ts`.
- `HocketApp/apps/module/manifest.ts`; `apps/api/src/contracts/hub-products-v2.ts`; `apps/api/src/infrastructure/hub-warehouse.catalog.ts`; `shared-inventory.ts`; `transaction-coordinator.ts`; `apps/api/src/registerFeatureModule.ts`; `tests/hocket-hub-warehouse.test.ts`.
- `WorksApp/manifest.ts`; `backend/src/infrastructure/hub.ts`; `tree.ts`; `shared-inventory.ts`; `backend/src/registerFeatureModule.ts`; `tests/works.fuel-hub.test.ts`; `tests/works.http-runtime.test.ts`.
- Core `src/core/hub/hub-products-registry.ts`, `hub-inventory-registry.ts`, zugehörige Verträge sowie Hub-Manifest und Hub-Vertragssnapshots aus der Vorbereitung.
