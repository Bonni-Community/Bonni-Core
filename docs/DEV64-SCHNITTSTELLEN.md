# Bestehende Schnittstellen bei der Weiterentwicklung erhalten

**Bonni Core 0.1.22-x-DEV64 · 21. Dezember 2026**

Ein vorhandenes Programm soll mit seiner bisherigen Schnittstelle weiterarbeiten können, wenn der Core, eine App oder ein Add-on einzeln aktualisiert wird. Diese Regel gilt für jede weitere Version innerhalb der jeweiligen Produktlinie. Alle beteiligten Produkte behalten ihre eigenen Release- und DEV-Nummern. Die gemeinsame Entwicklungsregel steht in [AGENTS.md](../AGENTS.md).

## Was beim Entwickeln gilt

Ein bisher erfolgreicher Aufruf muss weiterhin mit denselben Eingaben, Rechten und fachlichen Ergebnissen funktionieren. Erhalte auch die Rückgabefelder, Fehlerfälle, Ereignisse und bisherigen Datenformate. Eine ältere App muss beispielsweise eine Buchung mit ihrem bisherigen Aufruf abschließen können. Ein erneuter Versuch darf keine zweite Buchung erzeugen.

1. Bei kompatiblen Ergänzungen bleiben die alten Aufrufe unverändert. Neue Felder dürfen für alte Clients nicht plötzlich Pflicht sein.
2. Wenn sich der Aufruf oder seine Bedeutung grundlegend ändert, veröffentliche die neue Fassung parallel zur bisherigen. Auch wenn der Code intern umgebaut wird, bedient bei Bedarf ein Adapter die alte Fassung.
3. Der Anbieter registriert alle angebotenen Versionen. Das aufrufende Programm wählt ausdrücklich eine unterstützte Version. Ältere Clients dürfen V1 ohne Änderung weiter aufrufen. Neue Clients behalten einen funktionsfähigen Weg für ältere Anbieter. Eine verweigerte Berechtigung löst keinen erneuten Versuch über eine andere Version aus.
4. Eine neue DEV-Nummer allein rechtfertigt keine höhere Mindestversion. Die Prüfung bestehender Grenzen, Signaturen, Rollen, Mandanten, Datenschutz und Datenintegrität bleibt erhalten. Bei einem Konflikt die Freigabe anhalten und einen kompatiblen, sicheren Weg entwickeln.
5. Ergänze jede neue öffentliche Funktion um einen dauerhaften Test. Verwende bisherige Referenzen unverändert weiter. Neue Referenzen werden hinzugefügt. Das Löschen oder Ersetzen eines Tests, um einen fehlgeschlagenen Wechsel freizugeben, widerspricht der Entwicklungsregel.

## Was der Core jetzt durchsetzt

Der Dienstvermittler kann bei einem Anbieter dieselbe Dienstkennung gleichzeitig für V1 und V2 registrieren. Die Version, die freigegebenen Operationen und die Rechte werden pro Aufruf geprüft. Die Versionen gehen gemeinsam in Betrieb. Bei unvollständiger Registrierung wird keine Teilmenge aktiviert. Die besonderen Core-Aufrufe, etwa für Dokumentenerkennung und Kontolöschung, behalten ihre eigenen Freigaben. Die [technische Anleitung](../apps/backend/src/core/module-services/MODULE-SERVICES.md) zeigt eine parallele Deklaration.

Beim Prüfen einer Modulinstallation oder Aktivierung vergleicht der Core die bisher registrierte Beschreibung mit dem angebotenen Paket. Er prüft unter anderem die veröffentlichten Funktionen, Dienstversionen und Operationen, Zugriffsprofile, Anbindung an Hub und Erweiterungen sowie gespeicherte RPC-Routen mit ihren Anfrage- und Antwortregeln. Das funktioniert auch bei deaktivierten Modulen mit gespeicherter Beschreibung. Ältere Datenbankeinträge, die nur einen Dateinamen für den RPC-Vertrag enthalten, liefern keine Informationen zu den damaligen Einzelrouten. Dafür werden die archivierten Referenzen in den Entwicklungsprüfungen benötigt.

Die bisherigen [Prüfungen vor einem Core-Wechsel](DEV63-APP-KOMPATIBILITAET.md) bleiben aktiv. Eine fehlende oder unzureichend unterstützte Schnittstelle kann den Wechsel verhindern. Der Core installiert in diesem Fall kein erzwungenes App-Update. Er erzeugt keine fehlenden Implementierungen aus einer Versionsnummer.

## Dauerhafte Prüfungen

- `npm run build` startet nach dem Build automatisch `npm run test:interfaces`. Das umfasst die bisherigen Dienstaufrufe und Modulbeschreibungen sowie die parallele Registrierung. Der direkte Aufruf setzt einen aktuellen Build voraus.
- `npm run typecheck:workspaces` kompiliert zusätzlich einen bisherigen Aufrufer gegen die aktuellen Typen. `npm run test:compatibility` prüft auch lokale Updates, Paketübernahme, Versionsvergleich, Wiederherstellung und die unabhängigen Erweiterungen. Vor dem Packen mit npm laufen die Typ- und Kompatibilitätsprüfungen.
- Die Referenzen unter `tests/fixtures/core-api-preservation` werden bei einem Build nicht neu erzeugt. Die Prüfung umfasst 37 Core-Funktionen, 32 Dienstobjekte mit 150 Methoden, alte Aufruftypen für zwölf Dienste sowie 13 Paketbeschreibungen mit insgesamt 1.019 RPC-Aufrufen. Diese Zählungen betreffen unterschiedliche Ebenen und überschneiden sich.
- Die 13 Referenzpakete sind StüberlApp, KontorApp, WorksApp, HocketApp, RessortApp, S&B, Hub, Gourmet, Capture, Bonni Helfer, Serververwaltung, Docker und der mitgelieferte Messenger. Die ursprünglichen Profile für die älteren Works-, Ressort- und Serververwaltungspakete bleiben auf ihren geprüften Bereich begrenzt. Ändert sich die Grundversion des Core, muss der Nachweis auch für die neue Grundversion gelingen.

## Zusammenarbeit mit den einzelnen Projekten

Die begleitenden Entwicklungsordner besitzen eigene Regeln und eigenständige Offline-Prüfungen. Mit Node.js 24 läuft im jeweiligen Projekt `npm run test:interfaces`. Das benötigt keinen gleichzeitig aktualisierten Core. Bei den Projekten mit Modulschnittstelle liest die Prüfung die statische Paketbeschreibung und die Daten der bisherigen Schnittstellen. Bei einer neuen öffentlichen Fassung ergänzt `npm run interfaces:record` nach bestandener Prüfung eine weitere Referenz. Die vorhandenen Referenzen bleiben bestehen. Die Einführung eines neuen Projekts umfasst dieselben Regeln, einen ersten unveränderten Referenzstand und ausführbare Tests der öffentlichen Aufrufe.

Die beiden Sammlungen enthalten insgesamt 25 Entwicklungsprojekte. Sie decken auch frühere Produktlinien, eigenständige Messenger-Clients und die Vorschau von AccessKeyApp ab. Für MeetApp liegt das Änderungspaket 0.1.9 vor. Die Prüfungen der eigenen Schnittstellen bedeuten keine Freigabe dieser älteren oder eigenständigen Programme für Core x. Der eingebaute Messenger wird im Core gesondert geprüft.

## Ergebnis und Grenzen

Der Testwechsel von DEV63 auf DEV64 lief in einer isolierten PostgreSQL-Umgebung mit StüberlApp DEV41, KontorApp DEV137, Hub DEV10, Gourmet DEV37 und Bonni Helfer DEV4. Im Probestart wurden alle fünf geladen. Die Benutzerschnittstellen blieben im Probestart gesperrt. Nach dem Wechsel funktionierten die geprüften bisherigen Benutzeraufrufe und die Zugriffsbeschränkungen. Die App-Pakete blieben unverändert.

Die Projektprüfungen erkennen konkrete Änderungen an Vertrag, Struktur und getestetem Verhalten. Identische Feldnamen beweisen allein keine unveränderte Geschäftslogik. Weitere Funktionsprüfungen sind besonders bei Buchungen, Berechtigungen und Migrationen nötig. Externe Dienste, Mobilgeräte und Hardware wurden im Offline-Test nicht produktiv eingesetzt. Der Stand ist ein Entwicklungsarchiv ohne Produktionssignatur und ohne Änderung auf BoCo.

[Prüfergebnisse](verification/DEV64-Schnittstellen.json)
