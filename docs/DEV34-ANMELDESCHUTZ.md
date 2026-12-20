# Anmeldeschutz für Bonni Core

Stand 12. Dezember 2026. Die Schutzlogik ist in den beiden Core-Linien eingebaut und arbeitet ohne geöffnetes Verwaltungsfenster. Sie erfasst Antworten mit HTTP 401 oder 403 an der interaktiven Anmeldung und dem zweiten Anmeldeschritt. Ein abgelehnter Zugriff kann neben einem falschen Passwort auch andere Ursachen haben. Technische Fehler zählen nicht als Fehlversuche.

| Beobachtung | Reaktion |
| --- | --- |
| 3 Ablehnungen einer IP in 2 Minuten | Warnung in der Serververwaltung |
| 5 Ablehnungen derselben IP für dieselbe Anmeldekennung in 2 Minuten | 2 Minuten Pause für diese Kombination |
| 20 Ablehnungen derselben IP über verschiedene Anmeldekennungen hinweg in 2 Minuten | 1 Minute Pause für neue Anmeldungen von dieser IP |
| 60 API-Anfragen binnen einer Minute aus einem bisher seltenen Land | Hinweis, zunächst ohne Sperre |
| Zusätzliche 3 Ablehnungen einer IP innerhalb des 2-Minuten-Fensters bei einer solchen Spitze | 1 Minute Pause für diese IP |

Die verschärfte Prüfung wertet die bereits vorliegenden Ablehnungen derselben IP beim nächsten Fehlschlag mit. Vorhandene Obergrenzen für alle Anmeldeversuche und die eigenständige Zwei-Faktor-Sicherung gelten zusätzlich. Maßgeblich ist die tatsächlich zurückgegebene Wartezeit. Eine blockierte Anfrage verlängert die neue Pause nicht. Laufende Sitzungen bleiben erhalten. Bei einem geteilten Anschluss kann die IP-Pause mehrere Personen treffen.

## Ländererkennung

Bonni lernt aus den letzten bis zu 200 erfolgreichen Anmeldebeobachtungen. Pro Land und Minute zählt höchstens eine. Ab fünf Beobachtungen beurteilt Bonni Anteile unter fünf Prozent als selten. Die Anfragen werden nur an der Core-API gezählt. Der Vergleich ist ein einfacher lokaler Häufigkeitsvergleich. Die Herkunft allein beweist keinen Angriff. Reisen und VPN können den erkannten Standort ändern.

Die optionale Umgebungsvariable `BONNI_COUNTRY_CSV` im Backend enthält den absoluten Pfad zu einer vertrauenswürdigen, aktuell gehaltenen lokalen CSV- oder CSV.GZ-Datei ohne Kopfzeile. Spalten sind erste IP-Adresse, letzte IP-Adresse und zweistelliges Länderkürzel. IPv4- und IPv6-Bereiche dürfen nicht überlappen. Das Format entspricht beispielsweise [DB-IP Country Lite](https://db-ip.com/db/download/ip-to-country-lite). Bei Verwendung die Lizenz und Namensnennung des Anbieters beachten. Die Installation enthält keine Länderdaten. Nach einem Austausch den Core neu starten. Ohne Datei, bei unbekannten Adressen oder einem Lesefehler arbeitet nur der allgemeine Anmeldeschutz.

Die Herkunft stammt ausschließlich von der Netzwerkadresse, die das HTTP-Framework auflöst. Standardmäßig ist die direkte Gegenstelle maßgeblich. Eine vorgeschaltete Weiterleitung erfordert die genau passende vorhandene Einstellung `EXPRESS_TRUST_PROXY_HOPS` sowie eine geschlossene Strecke mit ausschließlich vertrauenswürdigen Zwischenstationen. Bei direktem Zugriff den Wert 0 beibehalten. Ein falsch konfigurierter Zugang kann fremde Adressen vortäuschen oder alle Nutzer unter einer einzigen Adresse zusammenfassen. Es werden keine MAC-Adressen aus Browserangaben verwendet.

## Daten und Grenzen

Die neuen Zähler liegen im Arbeitsspeicher eines Backend-Prozesses. Sie verwenden für die Anmeldung pro Prozess neu erzeugte, mit einem Schlüssel gehashte Kennungen. Das Add-on liest über `bonni.protection.status.v1` im gleichen Prozess nur Status, Anzahlen, Länderkürzel und Zeitpunkte. Es erhält darüber keine Namen, Passwörter oder IP-Adressen. Maximal 24 zusammengefasste Hinweise aus den letzten 15 Minuten erscheinen. Bestehende Anmeldeprotokolle bleiben unverändert. Ein Neustart setzt den Lernstand zurück. Mehrere Backend-Prozesse führen getrennte Zähler. Die Erkennung erfasst keine fremden Webdienste oder einzelnen Ping-Absender.

Für die Serververwaltung DEV.22 die zur Core-Version passende Variante installieren. Der Anmeldeschutz läuft unabhängig vom Add-on. Die neue Übersicht ist im Add-on unter **Schutz** erreichbar. Keine Datenbankmigration.
