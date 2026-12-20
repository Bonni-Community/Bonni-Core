# Benutzerverwaltung im Control Center

Unter **Benutzer** öffnet sich die Tabelle. Die Auswahl oben trennt Personen und technische Konten. Im Suchfeld lassen sich Benutzername, Anzeigename und mehrere Namensbestandteile eingeben. Die Suche findet zum Beispiel „Küche“ auch mit „Kueche“. Strg+K oder Cmd+K fokussiert das Suchfeld. Die Escape-Taste löscht die Eingabe. Über **Filter** lassen sich Status, Bereich und Rolle kombinieren. Die Rolle muss im gewählten Bereich zugeordnet sein. **Filter zurücksetzen** lässt die Suche stehen.

Mit einem Klick auf eine Zeile öffnet sich die Seitenleiste. Die drei Symbole führen direkt zu Konto, Rollen und Aktivität. Über die Pfeiltasten wechselt man in der Liste zwischen Konten. Pos1 und Ende springen zur ersten und letzten Zeile der aktuellen Seite. Die Felder in der Seitenleiste nutzen die vorhandene Kontobearbeitung. Bei ungespeicherten Änderungen fragt Bonni vor dem Wechsel nach. Änderungen werden erst nach erfolgreicher Serverantwort bestätigt.

Direkt bearbeitbar sind eindeutig zugeordnete Rollen persönlicher Konten, die sich vollständig aus dem installierten Modulkatalog abbilden lassen. Bei technischen, verwalteten oder gemischten Zuordnungen zeigt die Seitenleiste die Rollen an. Über **Rollen verwalten** bleibt der vollständige Dialog erreichbar. Unter **Konto** führen **Bearbeiten** und **Zugänge** zu den bisherigen Funktionen. Die Anmelderegeln und die Berechtigungen bleiben unverändert.

Für **Rollen vergleichen** zwei Konten über die Kontrollkästchen auswählen. Der Vergleich hebt die unterschiedlichen Zuweisungen je App hervor. Die Option **Nur Unterschiede** zeigt ausschließlich abweichende Rollen.

Die Zählung unter der Tabelle bezieht sich auf die gefilterten Konten. Die Fußleiste am Seitenende verwendet dieselbe Komponente und dieselben Systemdaten wie die Startseite. Sie zeigt den Server, das aktive Backend, den Datenbankstatus und die aktiven persönlichen Benutzer einschließlich Administratoren. Technische Konten zählen dort nicht mit. Die vorhandenen Abfragen aktualisieren die Benutzer alle 30 Sekunden und die Systemübersicht alle 15 Sekunden bei sichtbarem Fenster.

## Umfang und Prüfung

Die Oberflächenänderungen liegen in main und x vor. Die Version der bisherigen Core-Linie bleibt unverändert. Die x-Linie baut auf DEV35 auf. Für die Benutzerverwaltung sind keine Datenbankmigration und keine neuen API-Endpunkte erforderlich.

Beide Frontends bestanden 45 Tests, die TypeScript-Prüfung und den Produktionsbuild. Im Browser wurden die Tabelle, die Suche, der kombinierte Filter, der Rollenvergleich, die Navigation, die sechs Kontodialoge sowie der Wechsel zwischen Seiten mit Beispieldaten geprüft. Die Speichertests der Seitenleiste nutzten simulierte Antworten für Erfolg und Fehler sowie eine geänderte Kontoversion bei automatischer Aktualisierung. Bei sechs Beispielkonten passen Tabelle und Statusleiste ab 1280 × 720 auf den geprüften PC-Bildschirmen ins Fenster. Bei vielen Konten oder vielen Rollen bleibt die Seite scrollbar.

Die x-Integration prüft außerdem den Wechsel von der Startseite zur Benutzerverwaltung, den Systemstatus, die Suche und den Statusfilter mit einem lokalen Test-Core und einer temporären PostgreSQL-Datenbank. Es wurden keine Produktivkonten verändert und keine laufende Installation aktualisiert.
