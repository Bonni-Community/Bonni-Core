# Allgemeine Modulschnittstellen

Port bonni.module-services/v1, benötigt core.module-services. Ein Manifest deklariert metadata.moduleServices.provides [{id,version,operations}] und/oder consumes [{provider,id,version,operations,permission}]. permission muss im Manifest bereitgestellt oder angefordert sein. Core interpretiert keine fachlichen Nutzdaten. Die Quelle des jeweiligen Anbieter-Vertrags ist dessen Modul.

Register wird nur während der gestaffelten Modulregistrierung zugelassen. Alle angebotenen Dienste müssen vor Veröffentlichung registriert sein. Erst der synchrone Veröffentlichungscommit aktiviert Anbieter und Verbraucher. Vor dem Entladen werden ihre Fähigkeiten widerrufen. Ein Aufruf nach Deaktivierung oder eine dann eintreffende Antwort wird abgewiesen. Verbraucher dürfen nach Anbieter-Neuladen dieselbe deklarierte Schnittstelle erneut verwenden.

invoke(provider,id,version,operation,input) verlangt eine aktuelle verifizierte Benutzeridentität und die deklarierte Berechtigung. Der Anbieter erhält nur bestätigte sourceModule/actorAccountId und assertActive(), keine frei gesetzten Herkunftskennungen oder Zugangsdaten. JSON-Eingaben werden begrenzt und kopiert, Ergebnisse kopiert. Aufträge ohne aktuellen Benutzerkontext werden nicht als Benutzer ausgegeben; angenommene Hintergrundarbeit besitzt das zuständige Anbietermodul.

Der Port ist eine Fähigkeit innerhalb der gemeinsamen vertrauenswürdigen Node-Laufzeit, keine Isolation gegen bösartigen installierten Modulcode. Fachliche Eingabevalidierung, dauerhafte Quittungen, Konflikte und Wiederholungen definiert der jeweilige Anbieter. 401: keine verifizierte Identität; 403: fehlende Deklaration/Berechtigung; 409: inkompatibler Anbieter; 503: nicht aktiver Partner. Keine automatische Ersatzimplementierung.

## Mitgliederbereich

Eine App meldet Menüpunkte unter `metadata.memberNavigation` an. Jeder Eintrag
hat `section`, `label` und `profiles`. Zum Manifest gehört ein Moduldienst
`memberArea` in der Version `bonni.member-area/v1` mit den Operationen
`status` und `confirmPrivacy`.

`status` liefert `{ enabled: false }` oder
`{ enabled: true, sections, privacy: { version, text, acknowledged } }`.
Die App ermittelt die freigeschalteten Abschnitte und die gültige Bestätigung
für `context.actorAccountId`. Core blendet nur die Beiträge dieser App aus,
wenn sie ihren Mitgliederbereich abschaltet oder ihr Status fehlt.

`privacy.translations.en` kann zusätzlich die englische Fassung desselben
Hinweises liefern. `confirmPrivacy` bekommt die angebotene `version` und die
gewählte Sprache als `language` mit dem Wert `de` oder `en`. Die App prüft
diese Version erneut, speichert die Bestätigung für das Konto und meldet einen
Versionskonflikt mit 409. Der Aufruf ist für dieselbe Version wiederholbar.
Core lädt die Fachansicht mit `memberSection`, sobald `status` die Bestätigung
meldet. Die App prüft ihre Voraussetzungen weiterhin auf ihren Fachrouten.
Eine Bestätigung gilt nur für die App, die sie entgegengenommen hat.

## Mehrere Versionen desselben Dienstes

Ein Anbieter kann mit dem bisherigen Port `bonni.module-services/v1` gleichzeitig mehrere Fassungen unter derselben Dienstkennung betreiben. Der Core unterscheidet Anbieter, Dienstkennung und vollständige Vertragsversion. Produktversionen und DEV-Nummern spielen dafür keine Rolle.

Bei einer fachlichen Änderung bleibt das bisherige Angebot erhalten. Der Anbieter ergänzt die neue Version im Manifest und registriert vor dem Aktivieren für beide Versionen jeweils einen eigenen Aufruf. Der alte Aufruf muss weiterhin die gewohnten Eingaben, Ergebnisse, Datenzugriffe und Fehlermeldungen unterstützen.

```json
{
  "provides": [
    { "id": "receipt", "version": "example.receipt/v1", "operations": ["read"] },
    { "id": "receipt", "version": "example.receipt/v2", "operations": ["read", "extra"] }
  ]
}
```

Der Verbraucher kann nur V1 oder beide Versionen anfordern. Für jede Kombination aus Anbieter, Dienst und Version ist genau eine Anforderung zulässig. Die zugehörigen Rechte müssen im eigenen Manifest stehen.

```json
{
  "consumes": [
    { "provider": "addon.test", "id": "receipt", "version": "example.receipt/v1", "operations": ["read"], "permission": "legacy.read" },
    { "provider": "addon.test", "id": "receipt", "version": "example.receipt/v2", "operations": ["read", "extra"], "permission": "modern.read" }
  ]
}
```

Der Aufruf `invoke("addon.test", "receipt", "example.receipt/v1", "read", {x: 1})` erreicht weiterhin nur V1. Jede Version hat ihre eigenen Operationen und Rechte. Bei einem älteren Anbieter kann der Verbraucher den bisherigen Ablauf über V1 weiter nutzen. Ein angeforderter Aufruf ohne passende Version erhält bei vorhandenem Dienst den Fehler `MODULE_SERVICE_VERSION_UNSUPPORTED` mit Status 409. Der Core ändert die Version niemals selbstständig. Bei fehlenden Rechten oder einem gescheiterten Aufruf darf ein Verbraucher keinen zweiten Versuch über eine andere Version auslösen.

Sämtliche deklarierten Versionen eines Anbieters werden gemeinsam aktiviert. Bei einer fehlenden Registrierung oder einer bereits belegten Dienstkennung bleibt das bisherige Angebot bestehen. Beim Abschalten werden alle Versionen gemeinsam widerrufen. Auch Antworten auf noch laufende Aufrufe des bisherigen Anbieters verlieren ihre Gültigkeit.

Die Core-Aufrufe für Wartung, Mitgliederbereich, Archivwerkzeuge und Dokumentenerkennung bleiben auf die jeweils zugelassene V1 festgelegt. Für Kontolöschungen gelten die bisherigen Sonderrechte. Der Core wählt V3 vor V2, V1 ist nur für die Einsicht erlaubt. Er prüft erst nach der Auswahl, ob die Operation zulässig ist. Die reservierten Dienste bleiben dem Core vorbehalten.

Nach dem Build prüft `node --import tsx --test tests/module-service-versions.test.ts` vom Projektverzeichnis aus die parallelen Aufrufe, Berechtigungen, Fehlerfälle und den Wechsel des Anbieters. Der reguläre Testlauf schließt diese Fälle ein.
