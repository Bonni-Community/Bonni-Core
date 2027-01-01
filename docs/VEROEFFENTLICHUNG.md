# Bonni Core – automatische Übernahme veröffentlichter Quellen

Stand: 1. Januar 2027. Grundlage: Marios Freigabe für automatische Übernahme nach `main`, Ablage unter `SYSTEM` und automatische Kurzbeschreibung. Die Kurzbeschreibung und Suchbegriffe stammen aus Abschnitt 13 „Fortlaufende Dokumentation“ des Bauplans, Fassung 31. Dezember 2026.

## Ablauf

Der bestehende Core-Veröffentlichungsablauf prüft, baut, signiert und veröffentlicht den ausdrücklich freigegebenen Stand. Nach erfolgreichem Abschluss startet der getrennte Workflow `Veröffentlichten Core nach main übernehmen`. Ein `workflow_run`-Ereignis wird verwendet, weil die eigentliche Veröffentlichung mit GitHubs Workflow-Token erfolgt. Eine einfache Verkettung über `release.published` würde diesen Fall nicht zuverlässig auslösen.

Der Übernahmehelfer wird ausschließlich vom Verwaltungsstand auf `main` ausgeführt. Er lädt und startet keine Skripte oder Abhängigkeiten aus der zu übernehmenden Quelle. Er prüft den tatsächlichen Veröffentlichungslauf und den veröffentlichten Release einschließlich Auftrag, Version, Quellcommit, Inventarhash, Tag und Dateien. Ein fehlgeschlagener, unvollständiger, fremder oder veralteter Lauf darf `main` nicht ändern.

Der gesamte Git-Tree des bestätigten Quellcommits wird als `SYSTEM`-Unterbaum eingetragen. Dadurch bleiben alle Quellbytes und Dateimodi identisch. Beispielsweise liegen die aktiven Workspaces anschließend unter `SYSTEM/apps` und `SYSTEM/packages`. Alte Dateien aus dem vorherigen `SYSTEM`-Unterbaum werden nicht dazugemischt. Die Verwaltung außerhalb von `SYSTEM` bleibt erhalten, insbesondere Root-Workflows und bewusst gelöschte alte interne Verwaltungsdateien.

In demselben Commit werden `README.md` und `.github/bonni-main-publication.json` aktualisiert. Der README-Abschnitt beginnt mit dem Produktnamen und der festgelegten Kurzbeschreibung aus ein bis zwei Sätzen. Suchbegriffe, tatsächliche Version und Veröffentlichungsdatum, Änderungstext sowie Verweise auf Code, Download, Versionshinweise und technische Dokumentation werden automatisch aus den bestätigten Daten ergänzt. Die ausführlichen Dokumente bleiben Teil der veröffentlichten Quelle. Die Kurzbeschreibung ersetzt weder ihre Pflege noch die getrennte Freigabe einer Website-Veröffentlichung.

## Konflikte und Wiederholung

Die Übernahmen sämtlicher Versionen laufen in einer gemeinsamen Warteschlange. Vor der ersten Übernahme muss der bisherige `SYSTEM`-Tree dem ausdrücklich festgelegten Ausgangsstand entsprechen. Danach muss er dem letzten bestätigten Übernahmebeleg entsprechen. Direkte Änderungen an `SYSTEM`, eine zurückliegende Version oder dieselbe Version mit anderer Quelle werden abgefangen. Bereits unterstützte Versionszusätze wie `+f` bleiben zulässig: Bei gleicher SemVer-Rangfolge, aber unterschiedlichem vollständigem Versionsnamen, sind ein echter Quellnachfolger und ein späteres Veröffentlichungsdatum erforderlich; eine alphabetische Rangfolge der Zusätze wird nicht angenommen.

Die Änderung von `main` verwendet den unmittelbar vorher gelesenen Commit als genaue Erwartung und erfolgt ohne Force. Eine gleichzeitige Änderung führt zum Abbruch; es erfolgt kein blindes Überschreiben des neuen Standes. Ein identischer bereits übernommener Stand ist ein erfolgreicher wiederholter Aufruf.

Der eigentliche Release bleibt bei einem Übernahmefehler veröffentlicht und unverändert. Der Übernahmeworkflow kann separat erneut ausgeführt werden: Als `publication_run_id` wird dieselbe ursprüngliche erfolgreiche Laufnummer angegeben. `dry_run` prüft ohne Änderung von `main`. Es werden weder neue Installer gebaut noch Schlüssel angefordert noch Versionen oder Tags ersetzt.

## Getrennte Nachweise

`.github/bonni-main-publication.json` bezeichnet den aktuellen Core-Quellstand unter `SYSTEM`. Ein älterer Root-Beleg `BONNI-CONTAINER-RELEASE.json` beschreibt ausschließlich den damaligen Legacy-Container und wird nicht als Nachweis des aktuellen Quellstands verwendet. GitHubs automatische Tag-Quellarchive und die freigegebene Quellcode-ZIP behalten ihre ursprüngliche native Root-Struktur; `main` stellt denselben Inhalt unter `SYSTEM` bereit.

Die Verwaltung aktiviert diese Übernahme für künftige erfolgreiche Veröffentlichungen. Ein manueller Nachlauf darf ausschließlich einen bereits veröffentlichten, erfolgreich geprüften Stand übernehmen. Eine solche Übernahme ist keine erneute Produktveröffentlichung.
