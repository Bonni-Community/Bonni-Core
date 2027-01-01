# DEV57 – 7-Zip als persönliches, optionales Programm

Dieser Stand ergänzt das Öffnen und Entpacken von ZIP-, RAR- und 7z-Archiven in der Bonni-Dateiablage. Voraussetzung ist das Docker-Add-on DEV.9 mit einem freigegebenen 7-Zip-Containerimage. **Jeder Benutzer installiert 7-Zip selbst für sein Konto im Store.** Es wird weder allen Konten zugewiesen noch auf dem iPad oder dem Serverbetriebssystem als allgemeines Programm installiert. Das Containerimage kann auf dem Server gemeinsam zwischengespeichert werden; die Auswahl und Nutzungsfreigabe bleiben persönlich.

## Bedienung

Ein Doppelklick auf eine passende Archivdatei öffnet die Bonni-Archivansicht. Ohne persönliche Installation erscheint ein Hinweis mit **7-Zip im Store installieren**. Er öffnet den Store, führt aber keine Installation aus. Der Store zeigt **Für mich installieren**. Nach der Installation öffnen **Programme → 7-Zip** und die Store-Schaltfläche **Öffnen** die Dokumentenablage mit einem Hinweis zur Archivauswahl. Eine grafische Container-Fernbedienung ist für dieses Werkzeug nicht erforderlich.

Die Archivansicht zeigt die relativen Pfade und Größen. Benutzer können Dateien auswählen und **Auswahl entpacken** oder **Alles entpacken** verwenden. Das Originalarchiv bleibt erhalten. Entpackte Dateien werden über den bestehenden Core-Archivspeicher in die persönliche Dokumentenablage übernommen und nach Dateityp/Jahr einsortiert. Die Ordnerstruktur innerhalb der ZIP wird angezeigt; bei der Übernahme gelten weiterhin die automatisch benannten Bonni-Ordner mit höchstens sieben direkten Ordnern pro Ebene. Auch leere reguläre Dateien werden übernommen. Inhalt wird durch das Öffnen oder Entpacken nicht als Programm ausgeführt. Explizites Herunterladen des Originalarchivs bleibt möglich.

Ein teilweise fehlgeschlagener Vorgang bestätigt seine bereits übernommenen Dateien. Die Ansicht wählt für die Wiederholung nur die offenen Dateien aus. Eine Vorgangsnummer bleibt in diesem Tab bis zu 24 Stunden je Konto und Quellarchiv erhalten. Die Core-Uploadbestätigungen verhindern weitere Kopien bei einer verlorenen Antwort oder einer Wiederholung. Eine Gesamtfrist gibt langsame große Vorgänge als fortsetzbare Teilergebnisse zurück. Die Upload-Warteschlange aus DEV56 bleibt davon unabhängig erhalten.

## Container und Dateizugriff

Der Core prüft die Anmeldung und die Quellrechte und liest das konkrete Archiv. Zum Entpacken ist die Kopierberechtigung erforderlich. Er ruft ausschließlich den deklarierten, aktiven Dienst `addon.docker:archiveTools` mit Vertrag `bonni.archive-tools/v1` auf. Dieser prüft die persönliche Programmauswahl, aktuelle Katalogfreigabe, Version/Image und Laufzeit erneut. Eine Installation eines anderen Kontos erteilt keine Freigabe. Entfernen der eigenen Installation sperrt weitere Archivaufrufe.

Der vorhandene Docker-Runner startet je Arbeitsauftrag einen kurzlebigen, begrenzten Container aus dem geprüften Image. Er verwendet Docker Attach mit einem JSON-Auftrag über stdin und einer begrenzten Antwort über stdout. Im Standardbetrieb gibt es keine Containerports, Netzwerkverbindung, Host-Mounts oder Inhaltsprotokollierung in Docker-Logs. UID/GID 10000, schreibgeschütztes Root-Dateisystem, privates temporäres Dateisystem und Ressourcenbegrenzungen bleiben vorgeschrieben. Der Container erhält weder Core-Dateipfade noch Datenbankzugang oder Bonni-Anmeldedaten. Die eigentliche Ablage und ihre Rechte bleiben beim Core.

Das Image verwendet den unveränderten offiziellen 7-Zip-26.06-Entpacker. Es enthält die passenden Lizenz- und Quelldaten. Das Add-on liefert das gepinnte Container-Rezept für amd64/arm64 und das Werkzeug `tools/build-sevenzip.mjs`. Ein geprüftes veröffentlichtes Image muss anschließend über seinen unveränderlichen Digest in den bestehenden signierten Programmkatalog aufgenommen werden. Ohne diese Freigabe ist der 7-Zip-Storeeintrag als noch nicht freigegeben gekennzeichnet und kann nicht installiert werden. Eine Produktionssignatur wird nicht vorgetäuscht.

## Grenzen dieses Standes

- Ein einzelnes, unverschlüsseltes ZIP-, RAR- oder 7z-Archiv bis 25 MiB.
- Höchstens 500 Einträge und insgesamt 100 MiB entpackter Dateigrößen; je Datei höchstens 25 MiB.
- Höchstens 100 ausgewählte Dateien pro Vorgang und 24 Pfadsegmente.
- Passwortgeschützte und auf mehrere Archivdateien aufgeteilte Archive werden in dieser Ausbaustufe nicht unterstützt.
- Ungültige Pfade, Links, doppelte normalisierte Namen und überschrittene Grenzen führen zu einer verständlichen Fehlermeldung. Ausgewählte Dateien werden über stdout gelesen; Archivpfade dienen nicht als Ausgabepfade im Dateisystem.
- Die Integration betrifft normale Bonni-Archivdateien und die Dokumentenablage. Archive auf externen Cloud-/USB-Laufwerken werden hiermit nicht direkt entpackt.

## Prüfstand und Auslieferung

Gesamtbuild, TypeScript-Prüfung, **383 Core-Unit-Tests**, **337 Frontend-Tests**, Mirror-Journal-Prüfung sowie vollständige HTTP-/PostgreSQL-Integration sind bestanden. Die neue Datenbankprüfung umfasst persönliche Installation, fremde Konten, Quellrechte, teilweise fehlgeschlagene Übernahme, Wiederholung ohne weitere Kopien, leere Dateien und Entfernen der Installation. Sie nutzt einen eingesetzten Testprovider; die Core-Anmeldung, Dateiverschlüsselung, Speicherung und HTTP-Routen sind tatsächliche Implementierungen.

Der zusätzliche Touch-Browserlauf verwendet echte React-Komponenten und synthetische Store-/Workerantworten. Er prüft den Installationshinweis, die freiwillige persönliche Installation, den nativen Programmstart, die Dateiauswahl, Teilergebnisse und ein zweites Konto. Im Docker-Add-on sind außerdem die Runner-Protokolltests sowie elf Tests mit dem tatsächlichen offiziellen amd64-7-Zip, gestarteten CLI-Prozessen, ZIP/7z und einem echten RAR5-Testarchiv bestanden.

**Ein tatsächlicher Docker-Image-Build und Container-Gesamtlauf konnten ohne Docker-Dienst in dieser Arbeitsumgebung nicht durchgeführt werden.** Das arm64-Binary ist gepinnt, aber hier nicht ausgeführt. Veröffentlichung/Freigabe des Images und Installation auf BoCo stehen aus. Die gemeinsam zu prüfenden Pakete sind Core DEV57 und Docker-Add-on DEV.9. Ältere Core-43-Begleitpatches des Add-ons sind historische Referenzen und werden nicht über DEV57 angewandt.

Nachweise stehen unter `docs/verification/archive-dev57` und den regulären Gesamtprotokollen. Der Browserlauf ist mit `node tools/verify-archive-tools-browser.mjs` reproduzierbar. Die 1.727 Dateien in `migration/typescript` bleiben bytegenau unverändert. Ohne Git-Verlauf und bearbeitbaren main-Zweig bleiben vollständiger Git-Abgleich, `verify:baseline`, `verify:port` und `sync:check` offen; es wird kein neuer main-Abgleich behauptet.
