# Benutzer im Control Center · PC-Ansicht

Die Benutzerverwaltung startet in der Ansicht „Details“. Die Suche und die Filter grenzen die Liste auf der linken Seite ein. Personen und technische Konten bleiben in eigenen Gruppen. Klick auf eine Zeile wählt ein Konto. In der Kontenliste springen die Pfeiltasten nach oben oder unten, Pos1 und Ende zum ersten und letzten Eintrag. Eingabe und Doppelklick öffnen die Bearbeitung. Pfeil nach unten im Suchfeld fokussiert die Auswahl.

Rechts stehen der Status, die Zugangsart, die Oberflächen, die letzte Anmeldung und die Anzahl aktiver Sitzungen. Rollen werden nach App gruppiert. Über „Rollen verwalten“ gelangt man in den bisherigen Reiter „Funktion“. Die übrigen Schnellzugriffe öffnen die entsprechenden Reiter der Benutzerverwaltung. „Identität & QR“ erscheint für Konten mit einer zugeordneten Person. „Identitäten & QR“ oben rechts öffnet die gemeinsame Verwaltung.

Über „Liste“ ist die bisherige Vergleichsansicht verfügbar. Suchbegriff, ausgewählte Filter und Sortierrichtung bleiben beim Wechsel erhalten. Ein grüner Status kennzeichnet aktivierte Konten und ein grauer Status deaktivierte Konten. Die Anzahl laufender Sitzungen ist eine eigene Angabe. Wenn eine Auswahl durch einen Filter entfällt, zeigt der Detailbereich das erste passende Konto. Bei null Treffern bleibt kein fremdes Konto im Detailbereich sichtbar.

## Stand und Umfang

Die Änderung betrifft die Oberfläche beider Core-Linien. Die Berechtigungen, Anmeldedienste und gespeicherten Daten bleiben unverändert. Die bestehenden Kontodialoge werden weiterverwendet. Die separate HTML-Vorschau enthält ausschließlich Beispieldaten und erlaubt keine Änderungen an echten Konten.

Für BoCo mit Core x DEV29 und dem Netzwerkmodul DEV.18 gibt es ein separates Paket mit der überarbeiteten Benutzerverwaltung und der hellen Diagnose. Für eine vollständige Aktualisierung von Core ist die passende Freigabe des Netzwerkmoduls nötig.

## Prüfergebnisse

Die 41 Frontendtests, der TypeScript-Check und der Produktionsbuild waren für main, x und das Paket für DEV29 erfolgreich. Die sieben Benutzerdateien einschließlich des Tests sind in allen drei Varianten identisch. Der Zweigabgleich, die Portierungsprüfung und der Vergleich zur unveränderten Herkunftsreferenz waren erfolgreich. Die Typprüfung meldet keine Fehler. 535 explizite Verwendungen von `any` außerhalb des Frontends bleiben im Gesamtprojekt bestehen.

Die lokale Browservorschau wurde mit sechs Beispielkonten getestet. Bei 1280 × 720, 1366 × 768, 1440 × 900, 1536 × 864, 1600 × 900 und 1920 × 1080 passten die sechs Konten und die sechs nach drei Apps gruppierten Rollen im Beispiel ohne Bildlauf ins Fenster. Weitere Tests umfassten Tastatursteuerung, Filter, Sortierung, Auswahl nach Aktualisierung, leere Trefferlisten und Ansichtswechsel. Mit dem Produktionsstylesheet und lokalen Daten wurden die aufgerufenen Dialoge und die sechs Zielreiter geprüft. Der Vorbereitungsschritt für BoCo wurde mit einer lokalen Kopie des bisherigen DEV29-Frontends geprüft. Bei einer abweichenden Basis brach er wie vorgesehen ab.

Es erfolgten keine schreibenden Tests an echten Konten, keine Änderung der Datenbank, kein Betrieb des Docker-Kandidaten und keine Aktivierung auf BoCo.
