# Gourmet als eigenständiges Add-on der StüberlApp x

Bonni Core 0.1.22-x-DEV62 ergänzt den Installationsweg für Gourmet x. StüberlApp und Gourmet behalten eigene Versionsnummern und eigene Pakete. Gourmet bleibt optional. Die StüberlApp kann auch ohne Gourmet verwendet werden.

## Voraussetzungen

- Die StüberlApp x mit dem gemeinsamen Lager über den Hub bleibt der Einstieg für Gourmet. Als Ausgangsstand dient die StüberlApp x Dev41.
- Gourmet x DEV37 verwendet die Schnittstellen `stueberl.extension/v1` für die Einbindung und `stueberl.warehouse.gourmet/v1` für das Küchenlager.
- Die eigene Datendomäne `gourmet` gehört ausschließlich zu `addon.gourmet`. Bestände und Einkaufsdaten werden weiter über die StüberlApp verwaltet. Vor einer Übernahme sind Datenbank, Rezeptdateien, Medien und Zusagen gemeinsam zu sichern.
- Der Core, die StüberlApp, der Hub und Gourmet werden getrennt bereitgestellt. Dieses Core-Archiv enthält keinen produktiv signierten Installationssatz.

## Unabhängige Updates

Wenn die StüberlApp ihre Oberfläche oder andere Funktionen ändert, kann das vorhandene Gourmet-Paket weiterlaufen. Dafür müssen die benötigten Aufrufe, Berechtigungen und ihr Verhalten erhalten bleiben. Dasselbe gilt in der Gegenrichtung, wenn nur Gourmet aktualisiert wird. Für eine inkompatible Änderung sollte die neue Schnittstelle zunächst parallel zur bisherigen angeboten werden.

## Prüffälle vor dem Einsatz

1. StüberlApp mit aktivem Hub öffnen und den normalen Betrieb ohne Gourmet prüfen.
2. Gourmet auf einer leeren Testinstallation und anschließend getrennt mit einer Sicherung eines vorhandenen Datenbestands prüfen. Nach einem Neustart Rezepte, Bilder, Rollen, Tagesmenü und Zusagen vergleichen.
3. Nur die StüberlApp aktualisieren. Die Prüfsumme des Gourmet-Pakets muss unverändert bleiben. Menü anzeigen, Zusage wechseln, Anzahl als Manager kontrollieren und den Lagerzugriff prüfen.
4. Eine inkompatible Schnittstellenänderung in einem Testpaket simulieren und die Ablehnung vor dem Austausch kontrollieren. Auch bei einer vorübergehenden Verbindungsstörung darf kein zweiter Lagerbestand entstehen.

Die Liste beschreibt die Abnahme für den eigenen Betrieb. Für die Produktionsfreigabe sind die reguläre Signatur und die Prüfung auf dem Zielsystem erforderlich.

## Lokaler Nachweis am 20.12.2026

Als Prüfpaket diente Gourmet `0.1.1-x-DEV37+a`. Die 177 vorbereiteten Laufzeitdateien ergaben nach der kanonischen Inventarisierung die SHA-256-Prüfsumme `02988cbf098210c8971a0ced2e1ea0ea68e879dbb9876a7fe494d76049c322a2`.

- Mit dem lokalen Store und temporären Testschlüsseln wurde StüberlApp x Dev39 installiert, dann Gourmet und anschließend StüberlApp x Dev40 und Dev41. Die Prüfsumme der Gourmet-Laufzeitdateien blieb gleich. Eine simulierte Folgeveröffentlichung ohne `PUT /api/addons/gourmet/menu/attendance` wurde vor dem Austausch abgewiesen. Die Datenbank- und Sicherungsschritte des Store-Tests verwendeten Testfunktionen.
- In einer eigenen Prüfung mit dem Core-Modullader und zwei lokalen PostgreSQL-Datenbanken lief Gourmet während der Wechsel weiter. Die Stüberl-Datenbank, Identität und der Hub wurden simuliert. Die echte Stüberl-Anmeldung am Ereignisdienst wurde jeweils beendet und neu eingerichtet. Die drei Stüberl-Pakete enthalten denselben kompilierten Serverteil. Ein weiterer Test wechselte gezielt den Programmcode beider Module einzeln.
- Für den Fall, dass Gourmet erst nach dem Core-Start installiert wird, prüft die statische Auslieferung den aktivierten Moduleintrag und den freigegebenen Pfad. Der Test umfasst den ersten Aufruf, das Nachladen von Ressourcen und die nachfolgende Deaktivierung.
- Der Test mit dem PostgreSQL-Server prüfte getrennt eine leere Installation, die Migration des bestehenden v2-Schemas, die Spiegelung und den erneuten Start. Fehler beim Anlegen der Verbindung und fehlende Rechte wurden ebenfalls geprüft. Die ursprünglichen Verbindungsdaten blieben erhalten.
- Der Paketierer akzeptiert Gourmet mit eigenem Prüfbereich `ADDON:GOURMET` und dem separaten Freigabeschlüssel `RELEASE`. Ein vorhandenes Docker-Zertifikat gibt Gourmet nicht frei. Die Prüfung mit temporären Testschlüsseln verändert keine produktiven Vertrauenseinträge.

### Prüfungen wiederholen

Aus dem gebauten Core-x-Projekt mit Node.js 24 und seinen Entwicklungsabhängigkeiten ausführen.

```sh
node --test apps/backend/tests/gourmet-*.test.mjs apps/backend/tests/standalone-addon-*.test.mjs apps/backend/tests/addon-distribution-adapter.test.mjs
node --import tsx --test tests/certified-addon-publisher.test.ts tests/certified-gourmet-publisher.test.ts
```

Der Lieferumfang des Add-ons enthält den Test für den Vergleich beliebiger weiterer Stüberl-Versionen sowie die Browser- und Datenbanktests. Änderungen am Verhalten einer unverändert benannten Schnittstelle müssen mit diesen Tests geprüft werden. Der automatische Store-Abgleich vergleicht die deklarierten Aufrufe, Berechtigungen und Vertragsversionen, soweit der Host diese veröffentlicht.
