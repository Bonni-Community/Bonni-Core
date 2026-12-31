Historische unveröffentlichte Vorprüfung auf Basis DEV24. Maßgeblich ist jetzt der kombinierte DEV26-Bericht.

# Bonni Core x DEV25: StüberlApp-x-Anbindung

Basis: der gelieferte vollständige Core-x DEV24. DEV25 ergänzt zwei für StüberlApp-x DEV3 notwendige Korrekturen:

1. Der eingeschränkte deklarative App-Schemavertrag akzeptiert ausdrücklich den bestehenden Typ UUID. Das vorhandene Stüberl-Outboxmodell verwendet diesen Typ bereits. Es wird keine Datenbank oder Domäne umbenannt. Die entsprechende SQL-Whitelist ist auch im regulären main übernommen. Tests weisen weiterhin SQL-Injektion und die Core-Domäne als App-Ziel zurück.
2. Aktivierte dynamische Fachmodule liefern beim Core-Start ihre Routenmetadaten an die native Nest-Controllererzeugung. Die tatsächliche Ausführung bleibt an die dynamische Lebenszyklusprüfung gebunden. Deaktivierte/ersetzte Module werden dadurch nicht wieder freigegeben. Der Zusatztest prüft Veröffentlichung und Entfernung der Metadaten; die bestehenden Nebenläufigkeitstests bleiben aktiv.

Die eigentliche StüberlApp wird separat geliefert. Ihre isolierte Integrationsprüfung installiert und aktiviert das Modul über die normale Core-Modulverwaltung, verwendet getrennte persönliche Profile und das zentral verwaltete Barkeeperkonto und prüft Produkt/Wareneingang, Kreditrahmen, echten Kauf, idempotente Wiederholung und Chromium mit sicherem iframe-Kanal. Ein zweiter Prozess lädt das weiterhin aktivierte Modul neu: 532 App-Routen, insgesamt 869 native Routen; der gespeicherte Bestand bleibt 8 nach Eingang von 10 und Verbrauch von 2. Die App-Testnachweise liegen im Stüberl-DEV3-Paket.

Für Core wurden vollständiger Build, Typprüfung, bestehende Backend-/Frontend-/Transporttests und die bestehende isolierte PostgreSQL-/HTTP-/Browser-/Rechte-Prüfkette erneut ausgeführt. Vier zusätzliche Unitfälle betreffen UUID/SQL/Domänenschutz und native Modulmetadaten. Nachweise stehen unter `docs/verification/dev25` und in den aktualisierten üblichen Integrationsprotokollen.

**Offen bleibt der bereits dokumentierte DEV24-Befund zur redundanten Transaktionsspiegelung.** Die kleine App-Anbindungskorrektur löst dieses Problem nicht. Die Stüberl-Prüfung ist ausdrücklich für `normal` ausgewiesen; die Core-Rechteprüfung enthält weiterhin ihre getrennte Redundanzdiagnose. Keine Freigabe für redundanten Produktivbetrieb und kein produktiver Updatewechsel. Keine vorhandenen Daten wurden verändert.

Core main: der sichere UUID-Validator ist übertragen; die aktuelle gemeinsame Versionsregel ist abgeglichen. Die unveränderte Herkunftsreferenz bleibt erhalten. Core und Stüberl haben unabhängige DEV-Nummern. Die native Nest-Routenmetadaten-Erweiterung betrifft nur den x-Transport.

Die entpackte Core-Lieferung wurde zusätzlich frisch aus der Lockdatei installiert und vollständig gebaut. Nach Stüberl-Schema-Vorbereitung wurde Core erneut gebaut und typgeprüft; die reale App-Prüfung inklusive Browser und Wiederanlauf bestand auch in dieser frischen Kopie. Keine Funktionsquellen mussten dafür angepasst werden.
