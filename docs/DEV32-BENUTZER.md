# Bonni Core · Benutzer im Control Center

Die Liste in main und x DEV32 zeigt Personen und technische Konten mit ihrer jeweiligen Anzahl. Die drei Schaltflächen über der Liste filtern die Auswahl. Die Suche findet auch Rollen und akzeptiert „Stueberl“ für „Stüberl“. Der Filter grenzt die Auswahl nach Rolle und Status ein. „Zurücksetzen“ hebt die Filter auf.

Über den Namen oder die drei Punkte lässt sich das bisherige Fenster zur Verwaltung des jeweiligen Kontos öffnen. „+N“ zeigt die übrigen Rollen an. Die Liste lässt sich nach Benutzername sortieren und bei mehr als zehn Treffern in Seiten unterteilen. Nach dem Anlegen eines Benutzers wird nach seinem Namen gesucht. „Identitäten & QR“ ist direkt neben „Mitglied hinzufügen“ erreichbar.

Am Tablet stehen die ergänzenden Daten in der zweiten Zeile. Auf kleinen Bildschirmen zeigt „Zugang & Anmeldung“ die Oberfläche und die letzte Anmeldung pro Eintrag an. Die Statistik zu lokalen Zugängen und OIDC findet sich unter der Liste. Löschfälle bleiben an die bisherige Berechtigung gebunden.

## Umfang und Prüfung

Die Änderung betrifft die Oberfläche. Datenmodell, Anmeldung, Berechtigungen und Serverdienste bleiben unverändert. Die Frontendprüfungen umfassen die Tests im jeweiligen Projekt, den TypeScript-Check und den Vite-Build. Die lokale Browseransicht enthält Beispieldaten und nutzt nur für die Vorschau schreibgeschützte Dialoge. Eine Installation auf BoCo oder ein Test mit schreibenden Zugriffen auf Live-Konten ist hier nicht enthalten.

Für den vorhandenen BoCo-Stand mit dem auf DEV29 abgestimmten Netzwerkmodul DEV.18 gibt es ein separates Frontend-Paket. Dieses enthält auch die helle Diagnose. Für einen vollständigen Versionswechsel muss das installierte Netzwerkmodul zur Core-Version passen.

## Ergebnis

Alle 37 Frontendtests je Variante, die jeweiligen TypeScript-Prüfungen und Produktionsbuilds waren erfolgreich. Die betroffenen fünf Dateien stimmen in main, x und dem DEV29-Paket überein. Lokale Browserprüfung der Vorschau bei 13 Breiten von 320 bis 1348 Pixeln. Geprüft wurden auch die Kombination aus Suche und Filtern, die Sortierung, die Rollenanzeige, das Zurücksetzen nach null Treffern und das Aufklappen der mobilen Zusatzinformationen. Ein eigener lokaler Test hat die regulären Dialoge für Einzelkonto, Neuanlage und Identitäten mit dem gebauten Stylesheet und Beispieldaten geöffnet. Die serverseitige Speicherung war nicht Teil dieses Tests.

Der lokale Abgleich von main und x, die Portierungsprüfung und der Vergleich zur unveränderten Herkunftsreferenz waren erfolgreich. Die neuen TypeScript-Dateien der Liste enthalten kein explizites `any`. Das Gesamtprojekt weist weiterhin 535 explizite `any` außerhalb des Frontends auf. Die lokalen Prüfungen schließen weder eine Docker-Installation noch einen vollständigen Backend-Integrationstest ein.
