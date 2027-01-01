# Modulpfade vor Datenbankvorbereitung und Import

24. Dezember 2026, Ausgangsstand `80aa9f4`. Der freigegebene Schritt beschränkt sich auf Pfad-/Dateisystem-Containment. **10/10 neue Gegenproben und 3/3 bestehende Source-Loader-/PDF-Cleanup-Fälle bestehen, ohne Skips und mit Exit 0.** Kein Gesamtbuild, Integritywrapper, Paketmanagerlauf, Installation oder Veröffentlichung wurde vom Teilauftrag ausgeführt. Root führt die globale Build-/Typprüfung separat aus.

`platform/module-manager/module-entry-containment.ts` enthält einen reinen Pfad- und Dateisystemhelfer ohne Manifestausführung, Datenbank oder Modulimport. Manifestvalidierung und Runtime-Resolver verwenden dieselbe relative POSIX-Pfadregel. Normale Bundlepfade, ein einzelnes führendes `./` und sichere bisherige Registryfallbacks bleiben erhalten.

Abgewiesen werden insbesondere `..`-Segmente, absolute POSIX-/Windows-/UNC-Pfade, Backslashes, Prozent-/URL-Aliasformen, leere oder innere Punktsegmente, Steuerzeichen und nicht portable Komponenten. Die Runtime prüft jede Komponente des ausgewählten Pakets und seines Entries mit `lstat` und `realpath`; Symlinks, Spezialdateien und mehrfach verlinkte Entrydateien sind nicht zulässig. Der konfigurierte Modulwurzelpfad wird als administrative Basis kanonisiert; ein vom Modul gewählter Unterpfad darf diese Basis oder das eigene Paket nicht verlassen.

Der tatsächliche Loader löst den Entry vor seiner Datenbankvorbereitung auf. Nach der abgewarteten Vorbereitung prüft er dieselbe Pfadauswahl unmittelbar vor `import(entry)` erneut. Ein verschwundener oder umgeleiteter Entry sowie ein inzwischen anderer Fallback werden nicht importiert.

Die neuen Tests benutzen echte Dateien, Datei-/Verzeichnis-/Paket-Symlinks, interne Aliaslinks und Hardlinks. Sie führen außerdem den tatsächlichen `loadModule`-Funktionskörper aus und ersetzen ausschließlich seine externen Registry-/Datenbankgrenzen: Ein initialer Escape erreicht weder die Datenbankvorbereitung noch einen Top-Level-Modul-Sentinel. Ein während der Vorbereitung eingesetzter Symlink oder ein anderer Fallback erreicht keinen Import. Ein unverändert vorhandener normaler Backendentry erreicht seinen tatsächlichen Import. Die alten Source-Cleanup-Fälle bleiben unverändert erfolgreich.

Ausgeführt:

- `node --import tsx --test tests/module-entry-containment.test.ts`
- `node --test apps/backend/tests/core-loader-pdf-cleanup.test.mjs`

Protokolle der gezielten Prüfung: `weiterbau-20261224/final-system/module-entry-containment.log` und `weiterbau-20261224/final-system/module-entry-legacy-loader.log`. Die gemeinsame Schlussabnahme vom 25.12.2026 ist in `weiterbau-20261224/result.json` erfasst.

## Offener Provenienz-/Trustschritt

Dieser Schutz ist keine vollständige Provenienzfreigabe, Importgraph-Isolation oder OS-Sandbox. Gegen einen gleichzeitig schreibenden Angreifer mit vollständigen Dateisystemrechten wird keine atomare OS-Importgrenze behauptet. Die allgemeine eingeschränkte externe Ausführung bleibt separat offen.

| Quelle im Ausgangsstand | Tatsächlicher Beleg beziehungsweise Grenze |
| --- | --- |
| `scripts/apps/app-package.mjs:82–123` | Standalone-Addons brauchen die getrennte Hülle `ADDON-RELEASE.json`, Ed25519-Prüfung unter beiden eingeschriebenen Scopes `RELEASE` und `ADDON:<ID>`, genaue Payloadinventur sowie passende Modul-ID/-Art/-Version. |
| `scripts/apps/app-installer.mjs:171–197` | Archivhash, Signaturen, Replay-/Downgrade- und DEV-Bestätigung werden bei Installation geprüft. Der endgültige Receipt enthält jedoch nur Status, Identität, Version, Sequenz, Archiv-SHA und Datum. Er enthält weder signiertes Envelope noch genaue Livecode-Inventur. Der Payload wird ohne die außerhalb liegende Releasehülle kopiert. |
| `distribution/app-distribution.routes.ts:125–129` | Die Installationsfunktion aktiviert neuen Modulcode vor dem endgültigen Receipt. Ein künftiger Gate muss deshalb die verifizierte Installtransaktion und ihren Rollback korrekt behandeln. |
| `apps/APP-INSTALL-TRUST.json` | Der aktuelle Core enthält einen RELEASE-Key und APP-Scopes, aber keinen ADDON-Scope. Ein veröffentlichter Trustkandidat erweitert nicht automatisch den Trust einer laufenden Installation. |
| `system/integrity/core-integrity.ts:31–80,186–189` | Das signierte Coreprofil schützt Corecode und die Trustdatei, aber keine allgemeinen externen Modulbäume. Auch `apps/backend/bundled-modules` gehört nicht zum festen Profil. |
| `install/bundled-messenger.ts:45–79` | Das Stageverfahren kopiert einen Bundlebaum oder erhält eine bestehende Zielinstallation; es stellt keinen signierten Runtimecode-Provenienzbeleg aus. |
| Legalreceipts | Sie binden den Lizenz-/Rechtstextbestand, nicht den ausführbaren Backendpayload. |

Im untersuchten Workspace wurde kein vorhandener `app-install/addons/*.json`-Installationsreceipt und kein signiertes `ADDON-RELEASE.json` gefunden. Entwicklungsmanifeste und der Gourmet-Signing-Input sind keine fertigen Installations-/Signaturnachweise. Daraus wird keine Aussage über eine nicht untersuchte reale Benutzerinstallation abgeleitet.

Der nächste tatsächliche Provenienzschritt braucht eine Core-eigene unabhängige Payloadbindung: für bekannte First-Party-Bestände einen mit dem signierten Core gelieferten exakten Modul-/Version-/Dateibaum-Nachweis; für Standalone-Installationen einen verifizierbaren Installtransaktionsbeleg vor der ersten Aktivierung und einen dauerhaften Nachweis nach erfolgreichem Abschluss. Ein kompakter Archiv-SHA-Receipt allein beweist den aktuellen Livecode nicht; gegebenenfalls muss das ursprüngliche signierte Archiv erneut geprüft werden. Unbekannte Bestände dürfen nicht durch Hashen beliebigen aktuellen Livecodes automatisch als vertrauenswürdig eingeschrieben werden.

Herstellerfelder, `bonniCoreModule`, `autoInstall`, selbst deklarierte Rechte oder ein bekannter Modulschlüssel sind keine Freigabe. Eine gültige Herausgebersignatur ist zudem noch keine Berechtigung, externen Code im Coreprozess auszuführen. Dafür bleiben eine getrennte Ausführungspolicy und ein tatsächlich durchgesetzter eingeschränkter Host erforderlich. Es wurde keine neue Legacy-/DEV-Trustpolicy eingeführt.
