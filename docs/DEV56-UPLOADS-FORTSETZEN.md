# DEV56 – Upload-Warteschlange der Dokumentenablage

Die Dokumentenablage merkt ausgewählte, noch nicht bestätigte Uploads auf diesem Gerät. Sie speichert dazu eine vorübergehende Browserkopie des Datei­inhalts und die Auswahl mit Anzeigenamen in IndexedDB. Nach dem Neuladen oder Wiederöffnen der Dokumentenablage erscheint die Upload-Warteschlange mit **Fortsetzen** und **Verwerfen**. Es beginnt keine Übertragung allein durch das Wiederherstellen der Auswahl. Die anfangs leere Ablage und die automatische Ordnerstruktur aus DEV55 bleiben erhalten.

Vor jeder Übertragung fragt Bonni den Status der unveränderten Upload-ID ab. Ist die Datei bereits gespeichert, wird ihr Inhalt nicht erneut gesendet. Das gilt auch, wenn die vorherige Serverbestätigung verloren ging. Nach einer Bestätigung entfernt Bonni den Auftrag sofort aus dem Zwischenspeicher und bearbeitet die nächste Datei. Bei einem teilweise fehlgeschlagenen Auftrag bleiben nur die offenen Dateien in der Auswahl. Schlägt die lokale Bereinigung fehl, prüft das nächste Fortsetzen den Server erneut.

Dies setzt einen **Uploadauftrag mit vollständigen Dateien** fort. Eine innerhalb ihrer Übertragung abgebrochene einzelne Datei wird bei Bedarf vollständig erneut gesendet; diese Änderung ergänzt keinen Transfer ab einer bestimmten Byteposition. Neue Dokumente werden weiterhin über den bestehenden verschlüsselten Archivspeicher einmal gespeichert. Die automatische Kategorie-/Jahresansicht erzeugt keine weiteren Serverdateien.

## Gerät, Anmeldung und Grenzen

- Auswahl und Browserkopien sind nach dem vorhandenen Konto-/Organisationsbereich getrennt. Anmeldetoken werden nicht im Uploadspeicher abgelegt.
- Erfolgreiche Übertragung und Verwerfen entfernen die zugehörigen lokalen Aufträge. Die gemeinsame Abmeldefunktion invalidiert laufende Schreibvorgänge und bereinigt den Uploadspeicher; andere offene Tabs werden über einen reinen Bereinigungshinweis informiert. Bei erzwungenem Neuladen nach ungültiger Anmeldung erhält die lokale Bereinigung begrenzt Zeit zum Abschluss.
- Der Zwischenspeicher nimmt höchstens 100 offene Dateien mit zusammen 100 MiB je Bereich auf. Beim nächsten Zugriff werden dort gespeicherte Aufträge verworfen, die mindestens sieben Tage alt sind.
- Bei gesperrtem oder vollem Browserspeicher zeigt die Oberfläche einen Hinweis. Direkte Uploads während der geöffneten Sitzung bleiben möglich; eine Wiederherstellung wird dann nicht zugesagt.
- Browserspeicher ist kein dauerhafter Dokumentenspeicher: Das Löschen von Website-Daten und automatische Speicherbereinigung können offene Aufträge entfernen. Privates Surfen hat eine vergängliche Sitzung. Ein im Hintergrund angehaltener iPad-Tab führt keine zugesagte dauernde Hintergrundübertragung aus.
- Für den Server gelten weiterhin standardmäßig 25 MiB pro Einzeldatei und 5.000 registrierte Dateien pro Konto. Pro Ebene erscheinen höchstens sieben automatisch benannte direkte Ordner.

Die Wahl von IndexedDB verwendet die vorhandene technische Vorgehensweise der Foto-Warteschlange, mit eigenem Speicher für Dokumentenaufträge. Grundlage sind [IndexedDB mit File-/Blob-Werten](https://www.w3.org/TR/IndexedDB-3/), die [WebKit-Speicherregeln](https://webkit.org/blog/14403/updates-to-storage-policy/) und die [WebKit-Regeln für private Sitzungen](https://webkit.org/tracking-prevention/). Die Umsetzung wurde mit echtem IndexedDB in Chromium und einer Touch-Ansicht geprüft. Ein Test auf einem physischen iPad/Safari steht aus.

## Serverbestätigung und Kontotrennung

Der feste authentifizierte Uploadendpunkt akzeptiert optional eine UUID als `X-Archive-Upload-Id`. Eine Statusabfrage unter `document-archive/uploads/:uploadId` meldet, ob dieser Auftrag bereits gespeichert wurde. Sie bestimmt das Konto aus der Anmeldung und prüft Mitgliedschaft, Dateiquelle und aktuelle Leserechte erneut. Erledigte, inzwischen nicht mehr gültige Quellen werden als veraltete Aufträge gemeldet, statt unbemerkt eine neue Datei anzulegen.

Datei, Zugehörigkeit zur Dokumentenablage und Uploadbestätigung werden in derselben vorhandenen Datenbanktransaktion gespeichert. Auch gleichzeitige Wiederholungen derselben UUID erzeugen nur eine bestätigte Originaldatei. Eine andere Datei, ein anderer ursprünglicher Dateiname oder MIME-Typ mit derselben UUID wird zurückgewiesen. Der zuerst akzeptierte Anzeigename bleibt bei einer Wiederholung erhalten. Die bestehende Kontobereinigung entfernt auch die Uploadbestätigungen.

## Prüfung und Auslieferung

Gesamtbuild, TypeScript-Prüfung, 373 Unit-Tests, 329 Frontend-Tests, Mirror-Journal-Prüfung und vollständige HTTP-/PostgreSQL-Integration bestanden. Darin enthalten sind sechs Tests mit echtem Browser-/IndexedDB-Speicher. Eine zusätzliche Browserprüfung durchläuft tatsächliches Neuladen, Wiederherstellen der Dateiinhalte, verlorene Bestätigung, Kontowechsel, Fortsetzen ohne erneutes Senden der bestätigten Datei sowie Verwerfen und Abmelden. Die Browserprüfung nutzt einen synthetischen HTTP-Speicher; die getrennte PostgreSQL-Prüfung bestätigt reale Transaktionen, gleichzeitige Wiederholungen und die Zahl der tatsächlichen Speicherobjekte. Produktionsdaten wurden nicht verwendet.

Aktuelle Nachweise liegen unter `docs/verification/archive-dev56`; die regulären Gesamtprotokolle stehen außerdem unter `docs/verification`. Reproduktion nach Installation der Entwicklungsabhängigkeiten und Gesamtbuild: `node tools/verify-upload-resume-browser.mjs` und `npm test -w @bonni/core-frontend-x`.

Die 1.727 Dateien in `migration/typescript` stimmen unverändert mit dem vorhandenen Herkunftsmanifest überein. Diese Quellenverteilung enthält keinen Git-Verlauf und keinen bearbeitbaren main-Zweig; vollständiger Git-Abgleich, `verify:baseline`, `verify:port` und `sync:check` bleiben deshalb offen. Es wird keine neue Übernahme in die bisherige Core-Linie behauptet.

Sechs Workspace-Manifeste, interne Abhängigkeiten, Lock-Datei und API-Versionsangabe verwenden DEV56. Produktionssignatur und Installation sind ausstehend.
