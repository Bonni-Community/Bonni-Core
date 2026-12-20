# Ein Lager für StüberlApp und HocketApp

13. Dezember 2026 · Bonni Core 0.1.22-x-DEV39 · Hub 0.0.1-x-DEV.10 · StüberlApp 0.2.2a-x-DEV6 · HocketApp 0.2.1a-DEV28

## Einrichtung

Das Entwicklungspaket enthält alle drei Module im Core-Verzeichnis `apps`. Die Fach-Apps bleiben einzeln auswählbar. Veranstaltungen gehören zur HocketApp. Es gibt keine zusätzliche EventApp.

1. Das Paket in einen neuen Entwicklungsordner entpacken. Eine bestehende Einrichtung mit ihren Daten, Medien und Schlüsseln erhalten. Vor einem Update Core, Module und Datenbanken sichern.
2. Im Core-Ordner mit Node.js 24 und npm die Befehle `npm ci` und `npm run build` ausführen. Die App-Schemas werden aus den mitgelieferten Modulen zusammengestellt. Bei einem getrennten Paketverzeichnis müssen die Ordner `app/stueberlapp`, `app/hocketapp` und `addons/hub` dort gemeinsam bereitstehen. Für den Test zeigte `BONNI_MODULE_PACKAGE_ROOT` auf den absoluten Pfad zum Ordner `apps`.
3. Die Datenbanken und die Konfiguration der jeweiligen Core-Umgebung nach der Core-Anleitung vorbereiten. Für HocketApp müssen die vorhandenen Werte von `BONNI_ORGANIZATION_ID`, `BONNI_TENANT_ID` und `BONNI_SERIAL` gesetzt sein. Diese Werte nach einer Übernahme beibehalten.
4. Über die Modulverwaltung die gewünschte App installieren und aktivieren. Core prüft, installiert und aktiviert Hub automatisch. Die zweite App verwendet denselben Hub. Rollen für die Nutzung werden wie bisher über die Benutzerverwaltung vergeben.
5. Leere Lager können direkt buchen. Bei Altbeständen zuerst die offenen Prüfungen in den jeweils beteiligten Apps abschließen. StüberlApp bietet dafür **Jetzt abgleichen** in der Verwaltung und **Lager → Einstellungen** an. In HocketApp stehen die bisherigen Veranstaltungsbelegungen in den Lagereinstellungen zur Prüfung bereit. Keine Menge ein zweites Mal hinzufügen, wenn sie schon im zentralen Bestand enthalten ist.

## Betrieb und Daten

Hub führt Mengen und Reservierungen. Die Apps behalten ihre eigenen Belege, Zuordnungen und Anzeigen. Eine Reservierung verringert die verfügbare Menge. Erst ein Verbrauch ändert den physischen Bestand. Es gibt keinen periodischen manuellen Abgleich im laufenden Betrieb.

Die Abhängigkeit gilt für Lager-Apps mit dem gemeinsamen Produkt- und Inventarvertrag. Auch deaktivierte, noch installierte Lager-Apps zählen. Bei fehlendem oder inkompatiblem Hub-Paket bleibt die Installation gesperrt. Die bisherigen Sperren für offene Übernahmen und den Schutz schon übernommener Bestände bleiben bestehen. Der Installationsplan ändert keine Daten. Beim Start einer älteren Installation mit aktivierter Lager-App versucht Core die fehlende Hub-Abhängigkeit anhand des mitgelieferten Pakets zu ergänzen.

Die StüberlApp prüft Artikel, Mengen, Übernahmestatus und offene Buchungen vor dem automatischen Start. In HocketApp löst ein vorhandener Datensatz vorsichtshalber eine Prüfung aus. Die automatische Initialisierung wird je App in deren eigener Datenbank vermerkt. Bei einem erforderlichen Abgleich sind Buchungen gesperrt. Vorhandene Bestände oder Eventbelegungen werden bei der Aktivierung weder summiert noch gelöscht. Bestehende WorksApp-Installationen können eine eigene, offene Übernahme haben. WorksApp wird hier nicht mitgeliefert.

## Änderungen und Prüfumfang

- Die Paketverwaltung und die Prüfung von App-Paketen berücksichtigen Hub bereits bei der ersten Lager-App. Core prüft vor der Installation das Paket und nach der automatischen Einrichtung erneut die echte Modulregistrierung.
- Für die Aktivierung der HocketApp sind die zwei von ihr benötigten Nachrichtentypen für Bewirtung zwischen HocketApp und KontorApp in Core eingetragen. Eine echte Übergabe an KontorApp wurde nicht getestet.
- Die HocketApp verwendet innerhalb einer laufenden Datenbanktransaktion die bestehenden Tabellenzugriffe. Beim ersten Anlegen eines Kostenprofils wird das Profil als JSON gespeichert. Wiederholungen offener Nachrichten starten im regulären Intervall nach der Registrierung.
- Die StüberlApp trennt die Verwaltungsanzeige von der Barkeeper-Ansicht. Menü, Wertberechnung und kritische Lagerpositionen sind im zugehörigen Quellpaket dokumentiert.

Geprüft mit eigenen temporären PostgreSQL-Datenbanken und Testkonten. Core-Build, Typprüfung, Modul- und Oberflächentests sowie die Integrationsprüfungen für Datenbank, HTTP, Rechte und Spiegelung liefen lokal. Das Typaudit weist weiterhin dynamisch typisierte Bereiche im Core aus. Die vorhandenen Standorte und echte Buchungen blieben unangetastet. Es gab keinen Test einer produktiven Aktualisierung oder einer Installation aus dem öffentlichen Store.

Die maschinenlesbaren Ergebnisse der Anwendungstests liegen in `docs/verification/dev39-hub`. Die dafür verwendeten Testprogramme liegen im StüberlApp-Quellpaket unter `integration`.

## Ergebnisse vom 13. Dezember 2026

| Prüfung | Beobachtung |
| --- | --- |
| Erste Lager-App | Bei beiden Installationsreihenfolgen kam Hub automatisch mit. Deaktivieren, Deinstallieren und Löschen waren im Installationsplan gesperrt. |
| Fehlendes Paket | Der Plan lehnte die Installation ohne Hub-Paket ab. Bei einem bereits aktiven Hub war keine zweite Einrichtung vorgesehen. |
| Vorhandene Stüberl-Ware | Zehn Stück blieben bis zur Bestätigung erhalten. Eine zusätzliche lokale Buchung, ein Wechsel auf lokal und eine veraltete Bestätigung wurden abgelehnt. Die wiederholte Übernahme erhöhte die Menge nicht. |
| Stüberl-Verkauf | Nach dem Verkauf von zwei Stück aus zehn blieben acht. Eine erneute Übermittlung derselben Bestellung beließ den Bestand bei acht. |
| Veranstaltung „Vereinsabend“ | HocketApp reservierte drei der acht Stück. StüberlApp las acht physisch, drei reserviert und fünf verfügbar aus Hub. HocketApp zeigte ebenfalls fünf verfügbare Stück. Nach dem Storno zeigten beide wieder acht. |
| Neustart und Spiegel | Der Bestand war nach dem Neustart noch vorhanden. Die Bestandsprüfung ergab acht Stück auf der Haupt- und auf der zweiten Datenbank. |
| Barkeeper | Im Browser waren die Testpersonen und die Produktkarte sichtbar. Es erschien kein Hinweis zur Einrichtung oder zum Abgleich. |

Die Integrationstests verwenden einen gemeinsamen lokalen Core und einen Hub. Eine Netzwerkveranstaltung mit getrennten Servern und die Übernahme eines produktiven Hocket-Altbestands waren nicht Teil des Tests.
