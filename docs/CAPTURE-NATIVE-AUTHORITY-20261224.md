# Native Capture: lokaler Core-x-Integrationsstand vom 24.12.2026

## Herkunft und Umfang

Ausgangspunkt ist der frisch geladene GitHub-Zweig `x`, Commit
`a08607c71f607a81c3822acc9c98735e7a3fbfd3`, Baum
`df19b48a6887f4b39cab3b30f97d2e58ba09a3e9`. Der frühere ungesicherte
Arbeitsbaum wurde nicht wiederhergestellt. Dieser Stand ist eine neue, lokal
geprüfte Integration auf `work/capture-native-authority`; er wurde nicht
veröffentlicht oder produktiv aktiviert. `main`, `migration/typescript` und
Frontend-Quelldateien bleiben unverändert. Die allgemeine native Migration des
Core-Bauplans wird hierdurch nicht als abgeschlossen ausgegeben.

Core verwendet die gemeinsamen privaten Pakete `@bonni/capture-contracts` und
`@bonni/capture-sdk` in Version 0.1.0. Die Dateien in den vendorten Archiven
wurden mit den aktuellen gebauten Capture-Quellpaketen verglichen. Die Pins
stehen in `vendor/capture/SHA256SUMS` und `SOURCE.json`; dieselben Archive werden
von Kontor verwendet. Öffentliche Callback-Datenformate werden aus diesen
Schemas geprüft. Core definiert ausschließlich seinen privaten Speicher- und
Berechtigungszustand selbst. Es wurde kein Paket als bereits veröffentlicht
ausgegeben.

## Autorität und Transport

Eine Referenz besteht für Capture ausschließlich aus Schema und zufälliger UUID.
Core bindet sie an den tatsächlich vermittelten Modulaufruf: Anbieter,
Quellmodul, Dienst, Version, Operation, Eingabedigest, verifizierte Identität,
Sitzung und Anbieter-/Verbraucher-Lebensdauer. Die Bindung liegt in einer
Core-eigenen WeakMap; ein gleich aussehendes Kontextobjekt erhält keine Rechte.

Die Referenz wird vor Ausgabe in einer echten gerouteten PostgreSQL-Transaktion
als privater `SystemSetting`-Eintrag gespeichert. Die Lebensdauer beträgt
höchstens fünf Minuten und reicht niemals über den Ablauf des ursprünglichen
Core-JWT hinaus. Es gibt keine Annahme aus einem Speicher- oder JSON-Notlauf.
Ein Core-/Anbieter-Neustart widerruft die frühere Generation; eine verbliebene
Datenbankzeile allein erteilt keine neue Autorität. Ein wartender Auftrag braucht
nach Ablauf eine neue reguläre Freigabe, keine automatische Verlängerung.

Bei Annahme sowie bei jedem `accept`, `read` und `commit` werden Konto,
Sitzungsende, Zugangsdatenrevision, ursprünglicher Sitzungs-Tokenhash, JWT-Ablauf,
aktuelle Rollenrechte und App-Zugang erneut gegen Core geprüft. Die Organisation
und der Mandant werden aus ihren aktuellen gespeicherten Werten gelesen.
Fehlende Werte, Sperren, Löschsperren, Datenbankfehler, geänderte Mandanten sowie
deaktivierte Anbieter oder Verbraucher verweigern den Aufruf. Referenzwiderruf,
Ablauf und Lebensdauer werden nach asynchronen Prüfungen und unmittelbar vor
Callback-Nebenwirkungen nochmals geprüft.

Die native Fähigkeit unterstützt derzeit ausschließlich eine gesunde,
konfigurierte `normal`-Route mit normalem Primärziel und genau einem normalen
Schreibziel. `both`, `redundant`, ein fehlendes normales Ziel, Wartung,
`degraded` oder `lastFailure` sperren schon die Registrierung beziehungsweise
Aktivierung und jeden späteren Autoritätsaufruf. Dies verändert die bestehende
Spiegelung anderer Core-/App-Laufzeiten nicht. Ein lediglich eingeschalteter
JSON-Notlauf-Schalter gilt nicht als laufender Notbetrieb.

Der private Callback bietet nur `authorize`, `public-web`, `module-service` und
den ausdrücklich gesperrten Lifecycle-Vertrag. Webzugriff ist an die ursprüngliche
URL eines freigegebenen `capture.web`-Aufrufs gebunden und verwendet den
bestehenden begrenzten Core-Webleser. Der Moduldienst-Callback erlaubt nur die
geprüfte Übergabe `app.kontorapp` → `invoiceCapture.evaluate` →
`addon.bonni-helfer/documentEvaluation`; Ziel und unveränderter OCR-Text werden
aus dem ursprünglichen Aufruf abgeleitet. Danach prüft der reguläre Modulport
die tatsächliche Anbieter-/Verbraucherdeklaration und aktuelle Berechtigung.

Core validiert Callback-Ein- und Ausgaben mit den gemeinsamen Capture-Schemas.
Vor Einlesen eines authentifizierten Bodys reserviert der Callback Kapazität:
insgesamt höchstens 64 MiB, ein großer oder bis zu acht kleine Aufrufe.
Autorisierungsnachrichten sind auf 16 KiB begrenzt. Die Reservierung bleibt bei
einem Verbindungsabbruch bis zum Ende bereits laufender Verarbeitung erhalten.

## Lokale Konfiguration

Der Loader gibt die Fähigkeit nur an `addon.capture` mit folgender ausdrücklicher
Deklaration weiter:

```json
{
  "dependsOn": ["core.module-services", "core.processing-authority"],
  "metadata": {
    "captureNativeBridge": "bonni.capture.bridge/v1",
    "database": { "mode": "none" }
  }
}
```

Die bisherigen v1-Dienstnamen und -Versionen bleiben erhalten. Die native Bridge
erhält als Registrierung ausschließlich `services.moduleServices` und
`services.processingAuthority`. Ihr Moduldienstport enthält Registrierung und
gegebenenfalls den bestehenden Helfer. Core übergibt ihr keinen Router,
Prisma-/Datenbankclient, Dateiport oder Parserzugriff.

Benötigt werden diese privaten Konfigurationspfade:

| Variable | Inhalt |
| --- | --- |
| `BONNI_CAPTURE_HOST_SOCKET` | Unix-Socket des getrennten Capture-Hosts |
| `BONNI_CAPTURE_HOST_TOKEN_FILE` | Datei mit dem Host-Transporttoken |
| `BONNI_CAPTURE_CORE_CALLBACK_SOCKET` | eigener privater Core-Callback-Socket |
| `BONNI_CAPTURE_CORE_CALLBACK_TOKEN_FILE` | Datei mit dem unabhängigen Callback-Token |

Token sind reguläre Dateien mit Modus 0600, Eigentümer des Prozesses oder root,
ohne Hardlink und ohne symbolische Links. Verzeichnisvorfahren dürfen keine
Gruppen-/Fremdschreibrechte oder symbolischen Links besitzen. Die beiden Token
und Socketpfade müssen verschieden sein. Es gibt keinen TCP-/URL-Fallback und
keine Tokenwerte in Umgebungsvariablen oder Browserdaten. Der unabhängige
Capture-Wartungstoken wird der Bridge nicht übergeben.

Ein bestehender Callback-Socket wird nur bei unveränderter eigener Inode,
korrektem privaten Modus und eindeutig fehlendem Listener ersetzt. Aktive
Sockets, fremde Dateien, Symlinks und unklare Probe-Ergebnisse bleiben erhalten.

## Bewusst geschlossene Freigaben

**Dieser Stand ist keine Produktionsfreigabe.** Alle nativen Capture-Aufrufe
zur Kontolöschung einschließlich Vorprüfung, Aufbewahrungsvorschau und
Ausführung bleiben mit `CAPTURE_LIFECYCLE_CORE_WORKFLOW_REQUIRED` gesperrt.
Ein Administrator oder `core-precheck` wird nicht als unabhängige bestätigte
Workflow-Freigabe ausgegeben. Die vorhandenen Verträge werden dadurch nicht
durch eine permissive Ersatzimplementierung umgangen.

Der bestehende Core kann die getrennten Capture-Schreiber noch nicht über einen
realen Agent-/Wartungsnachweis anhalten. Deshalb sperrt
`CAPTURE_EXTERNAL_QUIESCENCE_REQUIRED` mit HTTP 423 die folgenden Operationen,
sobald native Capture-Konfiguration oder ein persistierter Präsenzmarker vorliegt:

- Systemsicherung, Anforderung und Ausführung einer Wiederherstellung;
- Cutover-Snapshot und Cutover-Wiederherstellung, einschließlich expliziter
  Quell-/Ziel-Storage-Mounts eines getrennten Hilfsprozesses;
- Datenbank-Vollabgleich und Wechsel beziehungsweise nachträgliches Neuladen
  einer geänderten Datenbankroute.

Der private Marker `system/native-capture-present` bleibt nach Deaktivierung,
Neustart oder Entfernung der Umgebungsvariablen bestehen. Ein fehlender Socket
gilt nicht als Nachweis gestoppter Schreiber. Ohne native Konfiguration und
Marker greift diese zusätzliche Sperre nicht. Der Marker darf nicht entfernt
werden, um eine erfolgreiche Abnahme vorzutäuschen.

Offen sind der echte Core-/Agent-Drain mit dauerhaftem Wartungszustand und
exaktem Datenbank-/Storage-Nachweis, gemeinsam geschützte Sicherung und Restore,
die kontrollierte Wiederaufnahme sowie der vollständige unabhängige
Lösch-/Aufbewahrungsworkflow. Eine getestete Capture-Spiegeltabelle allein
belegt keine laufende Übertragung externer Schreiber durch Core. Native
Spiegel-/Redundanzrouten bleiben deshalb gesperrt.

## Prüfung

Die gezielte Prüfung umfasst den produktiven Callback-Handler über gepaarte
Streams, Referenz- und Ablaufrennen, aktuelle Rechte/Sitzungen/Mandanten,
Portentzug und Loader-Registrierung, Dateirechte und Kapazitätsgrenzen, die
geschlossenen Sicherungs-/Routingpfade sowie bestehende Archiv-, Helfer-,
Anmeldeschutz- und Modul-Lebenszyklustests.

Ein echter temporärer PostgreSQL-Lauf erzeugt den Core-Prisma-Bestand, meldet
ein synthetisches Konto über ein tatsächlich signiertes Core-JWT und die echte
`currentUserMiddleware` an, speichert die Referenz und prüft Widerruf durch
Rollenentzug, Sitzungsende, Tokenwechsel, Kontosperre, Revisions- und
Mandantenänderung. Dafür wurden keine produktiven Konten oder Dienste verwendet.

Build- und Testnachweise liegen unter
`docs/verification/capture-native-20261224`. Der ursprüngliche fehlgeschlagene
gezielte Lauf bleibt als `core-targeted-before-test-fixture-update.log` erhalten:
Der isolierte Loader-Test benötigte die neu eingeführte echte Policy-Bindung;
eine Testmeldung kollidierte mit der Node-Assert-Fehlermeldung. Die bisherigen
Lebenszyklus-Assertions blieben erhalten, eine native Portisolationsprüfung kam
hinzu. Der abschließende Lauf steht in `core-targeted.log`: **53 Fälle, 52 bestanden,
0 fehlgeschlagen, 1 ausdrücklich wegen AF_UNIX/EPERM übersprungen**. Der
aktuelle Backend-Build einschließlich Prisma-Erzeugung und Seed-Typprüfung
sowie `tsc -p tsconfig.tests.json` bestehen.

Der reale Unix-Socket-Listener ist in dieser Ausführungsumgebung mit `EPERM`
gesperrt. Genau diese Prüfung ist ausdrücklich übersprungen; sie gilt nicht als
bestanden. Die gepaarten Streams ersetzen den Linux-Test von Socketrechten,
Neustart/Stale-Socket, Prozessisolation und tatsächlichem Core↔Host-Transport
nicht. Eine vollständige Core-Gesamtprüfung oder unveränderte Frontend-Abnahme
wurde für diesen begrenzten Auftrag nicht behauptet.
