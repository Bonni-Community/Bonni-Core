# Finanzupgrade: begrenzter lokaler Candidate-Pfad

Stand: 24. Dezember 2026. Keine Installation oder Veröffentlichung durchgeführt.

Der bestehende lokale Candidate-Supervisor kann den Finanz-Expand jetzt mit einem expliziten Einprozess-Übergang ausführen. Die Freigabe erfordert einen verbundenen, ausdrücklich markierten, nichtproduktiven Active-Fork. Unbekannte ältere IPC-Versionen, fehlgeschlagene Drains und weitere beobachtete Datenbanksessions führen zum Abbruch. Der allgemeine READY-Installer weist eine ausstehende Finanzmigration ab: geschlossene Ports belegen dort weder persistenten Receiver-Stopp noch vollständigen ACK-Drain.

## Reihenfolge

1. Der vorhandene Proxy sperrt neue Anfragen und entleert bestehende Anfragen und Tunnel.
2. Der Active-Fork speichert das request-/update-/manifest-/noncegebundene Wiederaufnahmejournal im privaten Runtime-Verzeichnis. Die festen Teilnehmer entsprechen beiden Seiten der tatsächlichen Finanzprotokoll-Policies: Hocket, Jeld, Kontor, POS und Stüberl.
3. Innerhalb der bestehenden Modul-Lifecyclequeue werden zuerst alle zuvor aktiven Teilnehmer persistent deaktiviert. Danach wird ihr vollständiger Dispose einschließlich laufender Publish-/Delivery-/ACK-Promises abgewartet. Betroffene Lifecyclemutationen bleiben während des offenen Journals mit Status 503 gesperrt.
4. Der Supervisor verlangt anschließend den bestehenden Shutdown-COMPLETE-Beleg und das tatsächliche Ende des alten Core-Prozesses. Abbruch per Signal oder Prozess-Kill ersetzt diesen Beleg nicht.
5. Beide historischen Ops-Ledger werden vor Änderungen geprüft. Alte Core-Mirror-Pakete werden vollständig zugestellt. Beide Maintenance-Verbindungen öffnen eigene Transaktionen mit unverändertem Ein-Sekunden-Locklimit und sperren die bestehenden Coretabellen. Nach den Sperren werden Sessionbestand und tatsächliche Journal-Leere erneut geprüft.
6. Exakt gehashte Migrationen und Ledgeränderungen laufen auf diesen Verbindungen innerhalb derselben Transaktionen wie die erneuerte Capture-Registrierung. Der bestehende Runner behält seine Hash-, Historien-, Transaktions- und Searchpathprüfungen. Captureargumente werden mit den tatsächlichen Spalten-/Schlüsselsignaturen verglichen; Primary und Reserve müssen identische Signaturen besitzen.
7. Reserve committet zuerst. Nach beiden Commits werden Capture-Signaturen, fremde Sessions und Journal-Leere erneut geprüft. Erst danach startet der neue Active. Seine gebundene Freigabe aktiviert ausschließlich die ursprünglich aktivierten Module; dann gibt der Proxy Verkehr frei.

Bei Teilcommit oder verlorener Commitantwort bleibt das dauerhafte Modul-Gate geschlossen. Wiederholung prüft Ledger und Capture erneut und vervollständigt den Übergang. Ein Rollback deaktiviert und drainiert zuerst den neuen Empfänger und weist vor dem Start beziehungsweise der Freigabe des alten Programms erneut beide vollständigen Capturezustände nach. Ein fehlgeschlagener Nachweis ist kein erfolgreicher Rollback. Neustarts quieszieren offene Journale vor dem Laden der Module; eine teilweise Reaktivierung wird dabei erneut deaktiviert und vollständig drainiert.

Der Candidate-Probe-Shutdown hat einen eigenen, eng gebundenen IPC-Grund. Nur ein markierter verbundener nichtproduktiver Candidate kann ihn verwenden. Daraus entstehen keine Finanzfreigabe- oder Emergency-Kontrollrechte.

## Nachweise

| Prüfung | Ergebnis | Protokoll |
| --- | --- | --- |
| Helper-, IPC-, Supervisor-, Paketauswahl- und Rollback-Gegenproben | 13/13, keine Skips | `finance-upgrade.log` |
| Echte isolierte Candidate-/Primary-/Reserve-Datenbanken | 14/14, keine Skips | `finance-upgrade.log` |
| Bestehender Core-/Domain-/App-Runner: gehaltene DDL-Sperre und Retry | 1/1 | `finance-upgrade-legacy-lock.log` |
| Bestehende Mirror-/App-Maintenance-Integration | 15/15 | `finance-upgrade-legacy-mirror.log` |

Der letzte direkte Lauf bestand 27/27 Prüfungen in ungefähr 10,10 Sekunden. Er belegt unter anderem die vollständige Entleerung alter Capturepakete, den Ein-Sekunden-Abbruch bei einem neu auftauchenden Reader, Rollback nach Capturefehler auf dem zweiten Ziel, verlorene Reserve-COMMIT-Antwort mit idempotenter Fortsetzung, Hashdrift, fehlende Callertransaktion, verschiedene Zielschema-Signaturen und eine gleichnamige Capturetrigger-Weiterleitung auf eine fremde Funktion. Ein realer Schreiber nach dem Reserve-Commit verhindert die Freigabe; sein bereits dauerhaft gespeicherter Intent bleibt bei Wiederholung auf beiden Zielen genau einmal erhalten. Das Entleeren verwendet die bereits nachgewiesenen beiden Maintenance-Verbindungen über die vorhandene Mirror-Leaseschnittstelle; keine gerade schließenden Zusatzpools werden als beendete PostgreSQL-Sessions angenommen.

## Deklarierter Applyumfang und unveränderte Historienprüfung

Der gesamte versiegelte SQL-Dateibestand wird weiterhin gegen Slot, Receipt-Inventur und sämtliche Contenthashes geprüft. Der Applyumfang besteht ausschließlich aus den im signierten Kompatibilitätsvertrag deklarierten neuen SQL-Dateien, in ihrer ursprünglichen Paketreihenfolge. Eine unveränderte, nur mitgelieferte alte App-Brücke darf nicht erstmals ungeplant ausgeführt werden. Code-only-Kandidaten prüfen die vollständige Inventur ebenfalls, haben anschließend aber keinen Migrationsrunner-Aufruf.

Die Gegenprobe kopiert alle aktuellen Original-Opsdateien in eine isolierte Kandidatenstruktur; nur der bereits geprüfte Slot-Resolver wird als enger Testport ersetzt. Die echte unveränderte Hocket/Kontor-Brücke scheitert auf der rollengetrennten Core-Basis erwartungsgemäß an ihrem Fremdvertrag. Der wirkliche Supervisor-Selektor gibt dennoch ausschließlich die deklarierte Finanzmigration zurück, und der wirkliche Candidate-Datenbankpfad wendet diese erfolgreich an. Die alte Brücke erhält keinen Ledgerbeleg.

Der rückwärtskompatible Runnerplan trennt deshalb `historyInventory` vom ausführbaren `applyMigrations`-Delta. Jeder Delta-Deskriptor muss einschließlich Originalbytes, normalisiertem SQL und SHA-256 exakt im vollständigen Inventar enthalten sein. Jede vorhandene Ledgerzeile muss dort mit unverändertem Namen und Hash wiedergefunden werden. Fehlende Dateien und Hashdrift stoppen vor der Finanzmutation. Die Reihenfolge bleibt für die wirksame Kette aus tatsächlich bereits angewendeter Historie plus explizitem Delta verbindlich; unapplied mitgelieferte Archivdateien werden weder ausgeführt noch als angewendet eingetragen. Ohne expliziten Plan bleiben die bisherigen `migrations`-/Ordneraufrufe All-Apply mit unverändert strenger Prefix-, Hash- und Historienprüfung.

Eine echte Anwendung der originalen `20260729-generic-extension-keys.sql` über den bestehenden Altport belegt den erfolgreichen historischen Corefall: Der wirkliche Candidatepfad und anschließend der Same-Transaction-Produktionsadapter wenden ausschließlich das deklarierte Finanzdelta an. Die alte Ledgerzeile samt Anwendungszeit bleibt unverändert, die undeclared App-Brücke bleibt ohne Ledgerbeleg, und Wiederholung überspringt das bereits angewendete Delta. Weitere reale Gegenproben verwerfen eine fehlende oder veränderte alte Datei, ein Delta außerhalb beziehungsweise mit anderen Bytes als im Inventar sowie eine vor die bestehende Historie zurückdatierte Lücke. Die alten All-Apply-Ports führen weiterhin alle angegebenen Dateien aus und verwerfen falsche Hashes, fehlende Historie und Nicht-Prefix-Ledger. Die gehaltene DDL-Sperre bleibt mit dem bestehenden Ein-Sekunden-Limit und erfolgreichem Retry geprüft.

Gültige Groß-/Kleinschreibungsvarianten werden im Compatibility-Parser, Deskriptorloader und Finanzgate identisch kanonisiert und gelangen in den gefencten Finanzpfad. Doppel-Slash-, Dot-/Parent- und Backslashvarianten werden durch den realen Manifestparser beziehungsweise Loader verworfen. Code-only prüft die vollständige Inventur sowohl im Candidate- als auch im Produktionsadapter und ruft keinen Migrationsrunner auf. Allgemeine neue historische Cross-App-Datenmigrationen bleiben eine eigene Betriebs-/Migrationsmatrix; diese Trennung erteilt keiner undeclared Brücke eine Ausführungsfreigabe.

Ausgeführt: `node --import tsx tools/test-finance-upgrade.ts`, `node --import tsx --test tests/migration-lock-budget.test.ts`, `node --import tsx tools/test-mirror-journal.ts`. Keine Produktbuilds, Prisma-Generierung, Integritätswrapper oder Zugriffe auf eine bestehende Installation durch diesen Arbeitsschritt.

## Geltungsgrenze

Der gespeicherte Scope heißt ausdrücklich `local-single-core`. Die vorhandene Host-/Supervisor-Prozesslease bleibt Grundlage für genau einen verwalteten lokalen Core. Sessionproben sind konservative Beobachtungen und kein PostgreSQL-CONNECT-Fence. Unkontrollierte zusätzliche oder entfernte Coreprozesse werden damit nicht unterstützt; dieser Nachweis behauptet keine globale Writer-Quieszenz und keine ausfallfreie Umschaltung. Fremdrechte, Loginattribute oder Datenbank-ACLs werden nicht erweitert oder ad hoc geändert. App-eigene Fachoutboxes und bestehende Geschäfts-/Frontend-Schnittstellen bleiben erhalten. Historische SQLbytes und Herkunftsreferenzen bleiben unverändert.
