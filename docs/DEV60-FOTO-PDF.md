# Fotos als durchsuchbare PDF speichern

Bonni Core 0.1.22-x-DEV60 ergänzt die vorhandene Dokumentenablage. Sie lässt sich über „Arbeitsplatz“, „Mein Stüberl → Dokumentenablage“ und in Kontor über „Meine Unterlagen → Dokumentenablage öffnen“ erreichen. StüberlApp Dev41, KontorApp DEV.137 und Bonni Helfer DEV4 können weiterverwendet werden.

## So geht es

1. Im Eingang der Dokumentenablage „Foto aufnehmen“ oder „Dateien auswählen“ verwenden. Auch hineingezogene Fotos werden unterstützt.
2. Kurz warten, bis neben „Original“ die Option „PDF“ erscheint. Bonni berechnet die Größe vor dem Hochladen auf dem Gerät. Für jedes neue Foto entsteht ein eigener Vorschlag. Bei mehreren Fotos wird der Reihe nach jeweils eines verarbeitet.
3. Über „Vorschau“ das tatsächlich in der PDF enthaltene Bild ansehen. Mit „100 %“ Beträge und kleine Schrift überprüfen. Bei einer schlechten Aufnahme oder ungünstigen Größenersparnis das Original wählen oder ein neues Foto aufnehmen.
4. Zum Speichern als PDF ausdrücklich „PDF“ auswählen und auf „Hochladen“ drücken. Die Vorauswahl ist „Original“. Wird die Übertragung während der Vorbereitung gestartet, gilt die aktuelle Auswahl.
5. Die Ablage erhält pro Foto nur die gewählte Fassung. Der Anzeigename bleibt erhalten. Eine vorhandene Datei auf dem Gerät wird nicht geändert. Bei direkter Kameraaufnahme hängt es vom Gerät ab, ob zusätzlich ein Foto in der Galerie gespeichert wird.
6. Bonni Helfer kann die ausgewählte Fassung wie in DEV59 den Kassenbons, Rechnungen und Verträgen zuordnen. Das Hochladen gibt die Datei für niemanden frei. Die Rollen lassen sich unter „Dokumentart und Freigabe“ auswählen.

## Text verwenden

Bei „Text durchsuchbar“ kann ein PDF-Leseprogramm erkannten Text suchen, markieren und kopieren. Das sichtbare Bild bleibt die Referenz. Die Textebene ist keine direkt editierbare Textvorlage. Ziffern, Kommas, Namen und Paragrafenzeichen können falsch erkannt werden. Wichtige Werte vor dem Übernehmen mit dem Bild vergleichen. Auch unsichtbarer Text ist Teil der PDF und wird bei einer Freigabe mitgegeben.

Bei „Nur Bild“ hat die Texterkennung keine brauchbare Textebene geliefert. Das kann etwa bei fehlenden Sprachdaten, einem Zeitlimit oder schlecht lesbarer Schrift passieren. Das Bild lässt sich weiterhin als PDF speichern. Scheitert die Umwandlung selbst, steht das Original zur Verfügung.

## Grenzen und Speicherung

- Unterstützt werden einzelne Standbilder im Format JPEG, PNG oder WebP mit passender Dateiendung. Die Obergrenzen liegen bei 25 MiB und 32 Megapixeln pro Bild. Bestehende PDFs werden nicht umgewandelt.
- Das Bild wird nach seiner Ausrichtung gedreht, auf weißem Grund abgebildet und als JPEG mit Qualitätswert 0,84 gespeichert. Die lange Seite wird auf höchstens 2.800 Pixel, die Fläche auf rund fünf Megapixel begrenzt. Die Umwandlung ist verlustbehaftet. Sie übernimmt keine EXIF-Daten des Fotos. Bereits stark komprimierte Bilder können als PDF größer ausfallen.
- Texterkennung und PDF-Erstellung laufen im Browser mit den mitgelieferten deutschen Sprachdaten. Die Umwandlung erfordert kein zusätzliches Add-on. Bonni Helfer DEV4 übernimmt die optionale Einsortierung nach dem Hochladen.
- Der lokale Zwischenspeicher für offene Uploads enthält die gewählte Fassung. Nach dem Neuladen oder einem begonnenen Upload wird diese Auswahl beibehalten, damit ein erneuter Versuch dieselben Daten überträgt. Für einen Formatwechsel vor der Übertragung kann das Foto neu ausgewählt werden.
- Es gibt keine automatische Änderung alter Dateien und keine Datenbankmigration. Das Paket gehört zur aktiven x-Linie und hat keine Produktionssignatur. Die historische TypeScript-Referenz ist unverändert. Im Quellarchiv fehlt der Git-Zweig main für einen neuen Zweigvergleich.

## Lokale Prüfung

Vier künstlich erzeugte Beispiele mit neutralen Dateinamen wurden in Chromium umgewandelt. Die Werte hängen von Motiv, Aufnahme und Browser ab. Die Tabelle verwendet dezimale MB. Die Oberfläche rechnet wie bisher mit 1.024 Bytes pro KB.

| Beispiel | Foto | Durchsuchbare PDF | Ersparnis |
| --- | ---: | ---: | ---: |
| Kassenbon, JPEG | 4,98 MB | 0,76 MB | 84,7 % |
| Rechnung, gedrehtes JPEG | 1,23 MB | 0,45 MB | 63,6 % |
| Mietvertrag, PNG | 2,70 MB | 0,37 MB | 86,5 % |
| Kassenbon, WebP | 0,69 MB | 0,37 MB | 46,1 % |

Die gebaute Oberfläche, der tatsächliche Core-Router und Bonni Helfer DEV4 wurden mit Testkonten und verschlüsseltem Speicher im Arbeitsspeicher geprüft. Alle vier PDFs wurden richtig eingeordnet und blieben privat. PDF.js und pdftotext konnten Text auslesen. Im Test wurde unter anderem ein Wort falsch erkannt und ein Paragrafenzeichen mit einer Ziffer verwechselt. Die Prüfung umfasst keine privaten Belege und keine Installation auf BoCo.

Die separaten Oberflächentests prüfen Vorschau, Größenvergleich, Formatwechsel, Fortsetzen und Kontowechsel mit simuliertem Konverter und Server. Weitere Prüfungen decken den Abbruch, die Bild-PDF bei ausgefallener Texterkennung sowie ungeeignete und beschädigte Dateien ab.
