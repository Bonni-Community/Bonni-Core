# Belegfoto mit Scan und Originalansicht

Bonni Core 0.1.22-x-DEV61 erweitert die vorhandene Dokumentenablage. Pro Foto lässt sich eine einzige PDF mit zwei Seiten speichern. Die Dokumentenablage bleibt aus StüberlApp Dev41 und KontorApp DEV.137 erreichbar. Bonni Helfer DEV4 übernimmt weiterhin die Einsortierung.

## Bedienung

1. Im Mitgliederbereich die Dokumentenablage unter „Arbeitsplatz“ öffnen. Ein Foto aufnehmen, auswählen oder hineinziehen.
2. Kurz warten, bis der Größenvergleich erscheint. Die Vorauswahl „Original“ lädt nur das Foto hoch. Für beide Ansichten „PDF · 2 Seiten“ wählen.
3. Über „Vorschau“ zwischen „1 · Scan“ und „2 · Originalfoto“ wechseln. Mit „100 %“ kleine Beträge, Unterschriften und feine Schrift im Detail prüfen.
4. Den Anzeigenamen bei Bedarf anpassen und die Datei hochladen. Es wird nur die ausgewählte Fassung übertragen. Eine erstellte PDF belegt einen Eintrag. Der Browser speichert die Auswahl für die Wiederaufnahme, soweit der lokale Zwischenspeicher verfügbar ist.
5. Die Unterlage ist zunächst privat. „Dokumentart und Freigabe“ erlaubt eine Korrektur oder gezielte Freigabe für Stüberl und Kontor. Eine Freigabe betrifft beide Seiten und den durchsuchbaren Text.

## Die beiden Seiten

**Seite 1 · Scan**  
Die Bildverarbeitung gleicht ungleichmäßige Beleuchtung aus und verstärkt den Kontrast der Schrift. Sie behält die Bildränder bei und schont farbige Markierungen. Die sichtbaren Buchstaben und Beträge stammen aus den Bildpunkten des Fotos. Die lokale neuronale Texterkennung legt den erkannten Text unsichtbar über den Scan. So lassen sich etwa Rechnungsnummern und Summen markieren, suchen oder kopieren.

Die Texterkennung kann Wörter, Sonderzeichen und Ziffern verwechseln. Kopierte Angaben vor dem Buchen mit dem Bild prüfen. Wenn keine brauchbare Textebene entsteht, zeigt die Auswahl „Nur Bild“. In diesem Fall enthält die PDF weiterhin beide Bildseiten.

**Seite 2 · Originalfoto**  
Das vollständige Foto bleibt in voller Auflösung ohne die Scanverbesserungen erhalten. Für unterstützte JPEGs übernimmt Bonni den ursprünglichen Datenstrom unverändert. Drehung und Spiegelung erfolgen über die PDF-Seite. Enthält das JPEG Standortdaten oder andere Kamerainformationen, können diese in der PDF enthalten sein. Vor dem Teilen prüfen, ob diese Informationen mitgegeben werden dürfen.

Für PNG, WebP und JPEG-Sonderfälle speichert Bonni die vom Browser dekodierten Bildpunkte in voller Auflösung verlustfrei mit einem eigenen Kanal für Transparenz, falls nötig. Dabei entsteht eine Ansicht des Fotos im Browserfarbraum. Der ursprüngliche Dateicontainer und alle seine Metadaten lassen sich daraus nicht vollständig rekonstruieren. Wer die Quelldatei selbst benötigt, sollte sie zusätzlich auf dem eigenen Gerät aufbewahren. Bei einer direkten Kameraaufnahme entscheidet das Gerät über die Speicherung in der Galerie.

## Dateigröße und Grenzen

Die zweite Seite erhöht häufig die Dateigröße. Die App zeigt den Größenvergleich vor der Auswahl. Das Limit für die erstellte PDF beträgt 25 MiB. Bei einer Überschreitung bietet die Oberfläche die einzelne Bilddatei an. Eine niedrigere Uploadgrenze des Servers gilt weiterhin. Bonni verkleinert die zweite Seite nicht, um ein Limit einzuhalten.

Unterstützt werden einzelne Standbilder bis 32 Megapixel und 25 MiB mit passender JPEG-, PNG- oder WebP-Endung. Animierte Formate und 16-Bit-PNGs bleiben beim Original. Für die Arbeitskopie auf Seite 1 gelten rund fünf Megapixel und 2.800 Pixel an der langen Seite. Bestehende Dateien in der Ablage bleiben unverändert.

## Lokale Prüfung

| Künstliches Beispiel | Bild | PDF mit zwei Seiten | Ergebnis |
| --- | ---: | ---: | --- |
| JPEG, Kassenbon | 4,98 MB | 5,72 MB | Kassenbons |
| JPEG, gedrehte Rechnung | 1,23 MB | 1,65 MB | Rechnungen |
| PNG, Mietvertrag | 2,70 MB | 2,39 MB | Verträge |
| WebP, Kassenbon | 0,69 MB | 2,34 MB | Kassenbons |

Die Größen sind dezimale MB. Die Oberfläche rechnet wie bisher mit 1.024 Bytes pro KB. Die Beispiele messen die Funktion mit diesen Dateien. Die konkreten Ergebnisse hängen von Bild, Format und Browser ab.

- Im gemeinsamen Test mit den gebauten Komponenten, dem Core-Router und Bonni Helfer DEV4 wurden vier Dateien hochgeladen. Die Testkonten und der verschlüsselte Speicher liefen lokal. Alle vier PDFs wurden wie erwartet einsortiert und blieben privat.
- Die PDF-Prüfung mit unabhängiger Darstellung und Textextraktion bestätigte die Seitenreihenfolge und die durchsuchbare erste Seite. Bei Testbelegen wurden Summen korrekt erkannt. Ein Wort, ein Datumsformat und Paragrafenzeichen zeigten Erkennungsfehler.
- Die JPEG-Prüfung bestätigte den unveränderten Datenstrom sowie die korrekte Darstellung der acht EXIF-Ausrichtungen. Für PNG und WebP wurden die dekodierten Farb- und Transparenzwerte mit dem Ausgangsbild verglichen.
- Die Vorschau wurde mit Umschalten, Zoom, Abbruch, Speichergrenze und Wiederaufnahme getestet. Es wurden keine privaten Belege verwendet.

Diese Änderungen gelten für die aktive x-Linie. Das Quellarchiv enthält keinen Git-Zweig main für einen neuen Zweigvergleich. Die historische TypeScript-Referenz bleibt unverändert. Das Paket ist ein Entwicklungsstand ohne Produktionssignatur und wurde nicht auf BoCo installiert.
