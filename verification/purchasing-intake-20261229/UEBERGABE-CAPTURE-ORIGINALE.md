# Capture, Originalarchiv und Einkaufsnachweise · Übergabe 29.12.2026

Entwicklungsstand, keine Veröffentlichung, keine Trust-Neusignierung und keine produktive Installation. Die vorhandene Parserisolation und die Autorisierung pro Lesen/Commit bleiben verbindlich.

## Tatsächlich verbunden

Core Archive stellt `storeFile` und `readFileBytes` additiv bereit. Beide benutzen den vorhandenen berechtigten, verschlüsselten Archive-Upload/Download einschließlich Integritätsprüfung und Audit. Upload-Replays werden dauerhaft an Modul, bestätigtes Konto, Operation und tatsächliche Bytes gebunden. Geänderte Inhalte unter derselben Operation scheitern mit 409. Ein berechtigter Finanzprüfer verwendet sein eigenes Konto und aktuelle Dateirechte.

Stüberl registriert echte Core-Dateien oder lädt unveränderte Bytes in einen ausdrücklich gewählten berechtigten Archivordner. Der Server liest die Datei und berechnet SHA256 selbst. Grenzen: 10 MiB, XML 8 MiB; PDF, JPG, PNG, application/xml und text/xml. Kein klientischer Hashbeweis, kein privater Dateipfad/URL als Autorität.

`StueberlPurchasingIntake` hält Revision, CAS, ursprüngliche Datei/Hash, echten Capture-Lauf, geschützte Vorschläge und explizite Quellenprüfung. Capture-Vorschläge buchen weder Waren noch Geld. Freizeichnung verlangt zwei verschiedene bestätigte Personen aus Core RequestIdentity; Zweitkonten derselben Person und technische/personlose Konten gelten nicht als zweite Person. Finanz-/Wareneingangsdomänen prüfen vor jeder Übernahme die freigezeichnete Revision und aktuelle Originalbytes erneut.

Capture bietet zusätzlich `purchasingCapture`, Version `bonni.capture.purchasing/v1`, exakt `extract/detail/retry/cancel`, ausschließlich für app.stueberlapp. Die alten acht Angebote sind vollständig unverändert und separat geprüft. Der neue Weg verwendet bestehende CaptureJob/CaptureInput, dauerhafte Dateien, Autoritätsgates und denselben isolierten `invoice.extract`-Worker. Kein zweiter Parser oder unsicherer PDF/XML-Fallback. Der ältere Queue-Delta vom 24.12.2026 wurde gegen alle aufgezeichneten Eingangs-Blobhashes geprüft und vollständig vor dem Zusatz eingebunden.

## Herkunft

Capture-Ursprung: Capture-Kontor-Core-Architektur-Arbeitsstand-20261224.zip; SHA256 c3b2c6b616d85c79b294c600d5a1bca7b0a170cd8708e972b57862dd75e0477a. Library ID libfile_fde3_f-c93b383999448191b2b89a6675966bbb_b28e40a0ca14819182a4c627e29f6d8c, Version 0.
Core-Ursprung: Bonni-Core-Update-Werkzeug-Managed-Quellstand-20261226.zip; SHA256 2d56a6a1de8497ba249aea5fd0a82a500bde790d090148d3f6e6fd24b85de176. Native-Port-Delta bleibt erhalten.

## Prüfungen

| Nachweis | Tatsächliches Ergebnis |
|---|---|
| Capture Backendbuild | bestanden |
| Capture vollständige Backendregression | 235 Tests: 232 bestanden, 3 bestehende Unix-Listener-Skips, 0 Fehler |
| Capture native Interfaces | 6/6; ursprüngliche acht Definitionen exakt erhalten, neuer neunter Vertrag separat |
| Neuer echter PG-/Worker-Test | 4/4: XML, echter pdftotext-PDF-Text, eingebettetes CII per pdfdetach, tatsächliche JPG-OCR mit tesseract; Originalbytes unverändert, Lauf-/Ergebnis-Replay dauerhaft |
| Strenger Unix-PG-/Workerlauf | ausdrücklich fehlgeschlagen: listen EPERM; keine Unix-Transportabnahme behauptet |
| Core Gesamtbuild | bestanden, neuer Capture-Vertrag aus dem eindeutig benannten Vendor-Tar aufgelöst |
| Core typecheck:workspaces | bestanden nach fünf minimalen optionalen Objektfeldkorrekturen in zwei nachweislich unveränderten Baseline-Dateien; keine Typkonfiguration abgeschaltet |
| Core Native-/Archiv-/Capture-Regressionssatz | 43 Tests: 42 bestanden, 1 bestehender Unix-Skip, 0 Fehler |
| Stüberl Intake gezielt | 8/8 inkl. tatsächlicher Personenbindung, Archivwiderruf, CAS, Replay |
| Stüberl Einkaufsretention gezielt | 6/6, bestehender Core-Retentionport mit synthetischer Vault-Testgrenze |
| Additive Runtime-Schemamigration | echte frische PostgreSQL; bisherige 253 Tabellen erhalten, 15 Tabellen additiv = 268; vorhandener Supplier unverändert; zweiter Lauf alreadyApplied; Runtime-CRUD erlaubt, DDL abgewiesen |

Die drei Capture-Skips heißen exakt:
- actual Capture broker forks the real parser and serves the unchanged legacy socket protocol
- actual Capture broker kills a child at its processing deadline
- The Unix client serializes services, retries only busy admission and cancels queued work

Im positiven Worker-Test ersetzt ausschließlich der Testtransport Unix durch echte Child-IPC zum unveränderten gebauten Parserworker. Keine injizierten Toolantworten; tatsächliche PostgreSQL-Modelle/Migrationen und Runtime-Rolle. Der Core-Autorisierer ist im Test eine widerrufbare synthetische Abhängigkeit. Netzwerk-/Containerisolation und ein produktiver Linuxbetrieb werden damit nicht abgenommen. Vorhandenes tesseract hat eng/osd, kein deu; JPG-Positivfixture nutzt die erkannte vorhandene englische Fähigkeit.

## Retention und Betrieb

Alle 15 Einkaufsmodelle sind im Scope, Runtimevertrag und vollständigen Scalar-Erasurekatalog; neue zehn Modelle einschließlich OriginalClaim sind verpflichtende PURCHASING_EVIDENCE. Core verwaltet das additive Upgrade mit Quell-/Vertrags-/Manifesthash; keine destruktiven SQL oder angewendete Live-Migration.

Aktive Bestellungen, widersprüchliche Empfangsmengen, Verarbeitung, offene Rechnungen, ausstehendes Kontor-Posting und ungeklärte Händlerauszüge blockieren konkret mit ORDER/CLARIFICATION/INVOICE/PAYMENT/CLAIM. Gemeinschaftlich weiter benötigte Waren-/Finanz-/Lieferantennachweise bleiben ausdrücklich SHARED_SUBJECT: eine Löschfreigabe ersetzt keine sichere Übertragung gemeinsamer fachlicher Belege.

Ein ausschließlich zugeordneter abgebrochener, unbeanspruchter Intake kann den vorhandenen kontrollierten Core-Ablauf durchlaufen: required retain, aktuelle Originalprüfung, genehmigter Grund/Zeitraum samt Core-MFA, versiegeltes capture, sanitisiertes Originalmodell und verify. Die App erfindet weder Aufbewahrungsgrund noch Frist. Archivierte Eingänge verschwinden aus der operativen Inbox und werden bei direktem Zugriff klar als archiviert gemeldet.

Alle drei Stock-Duplikatfences (`warehouse:purchase-original:`, `warehouse:purchase-original-file:` und `warehouse:purchase-original-hash:`) sind opak über Akteur/Datei und Ciphertexthash indiziert. Nach versiegelter Archivierung wird die persönliche Attribution entfernt; alle drei Schlüssel und der technische Originalbezug bleiben erhalten und verhindern erneute Warenbuchung. Fremde Nachweise werden dabei nicht entschlüsselt.

Offen bleibt die erlaubte echte Unix-Broker-/Linux-Betriebsabnahme und eine sichere gemeinsame Archiv-/Übertragungsentscheidung für SHARED_SUBJECT-Daten. Der Main-Zweig war nicht verfügbar; keine Behauptung über einen Vergleich oder Merge.

## Ergänzung: identische Bytes unter anderer Datei-ID

Der Stockpfad bindet zusätzlich die tatsächlich serverseitig gelesene SHA256 dauerhaft. Auch ein erneuter Upload mit anderem Namen, anderer Intake-ID und anderer Core-Datei-ID darf keine zweite Warenbuchung erwerben. Frühere Bestände ohne SHA-Fence werden über ausschließlich technische serverseitige Intake-/Dateireferenzen erkannt, ohne fremde geschützte Belege zu entschlüsseln.

Der gemeinsame Finanzclaim hält zusätzlich `purchasing-original-finance-hash:<serverApprovedSha>`. Der Wert enthält ausschließlich Schema, SourceHash, ownerType und ownerId. Ein anderer Finanzowner wird abgewiesen, derselbe kann einen älteren Claim in derselben vorhandenen Core-TX idempotent nachindizieren. Neue Prisma-/SQL-Felder sind dafür nicht erforderlich. Alle drei Stockfences bleiben auch nach kontrollierter Retention erhalten.

Gezielter finaler SHA-/Handoff-/Document-/Expense-/Retention-Satz: 60/60 bestanden; Backend-Typecheck bestanden. Vollständige Logs: App verification/purchasing-intake-20261229/sha-fence-tests.log und sha-fence-types.log.
