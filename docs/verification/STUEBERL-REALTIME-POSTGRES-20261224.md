# Stüberl-Realtime: unabhängige PostgreSQL-Abnahme

24. Dezember 2026: **9/9 echte PostgreSQL-Fälle bestanden, keine Skips, Exit 0**, Testprozess ungefähr 16,26 Sekunden. Keine bestehende Installation wurde angesprochen oder veröffentlicht.

## Quelle und Installationsvertrag

Geprüft wurde die aktuelle App unter `realtime-work/StueberlApp/apps/app/stueberlapp` mit ihrer vollständig verifizierten ursprünglichen Importbasis. Der Runner liest alle App-Prismateile rekursiv und sortiert. Der unveränderte echte Core-Port `readAppSchemaUpgrade` prüft Originalmanifest, vollständigen Quellhash und Deskriptor vor jeder Generierung und Datenbankverbindung. `upgradeAppSchema` installiert den vollständigen Vertrag mit 252 Tabellen; sein zweiter Aufruf muss bereits angewendet melden. Es gibt kein Ersatzschema und keinen Prisma-Push.

| Beleg | Wert |
| --- | --- |
| Vollständiger App-Quellhash | `a76f0fbf72dcb6f9a23c9ecf3cb82a40a0bd85f5791ff4c3a7d13c7e3791be86` |
| Installationsdeskriptor | `43d3d9dbae189a4ab88887898898b29e4e6c80d66d0fc66df6dfdba7bfb61c90` |
| Runtime-Rolle | `stueberl_user`, LOGIN, NOINHERIT, NOSUPERUSER, NOCREATEDB, NOCREATEROLE |
| Eigentümer | `stueberl_owner`, NOLOGIN |

Nur ein privates wegwerfbares `/tmp`-Verzeichnis erhält den ausführbaren Appclient und ein Bundle der tatsächlichen gemeinsamen V1/V2-Projektion `loadOpenBierdeckel`. Der Runner verändert keine Produktclients, Produktprismaschemata oder App-Abhängigkeiten. Die Approlle kann weder private Core-/Hub-Probetabellen lesen noch Tabellen anlegen oder die getrennte fremde Core-Datenbank öffnen. Core- und Hubports werden nicht instanziiert. Sämtliche Fachdatensätze sind synthetisch.

## Geprüftes Verhalten

1. Echte TabSession-, TabGroup- und verschachtelte Tab-Fachänderungen schreiben Revision, Change und Outbox vor demselben Commit. Verschachtelte Transaktionen ergeben genau eine Revision; konservative zusätzliche Singlewrites ebenfalls. IDs, Stream und Revision der technischen Zeilen stimmen überein. Raw-SQL am App-Realtimedecorator bleibt verboten.
2. Der optionale vertrauenswürdige Origin-Resolver persistiert eine gültige UUID im zugehörigen Event. Standardnull, explizites null, ungültige Werte und Resolverfehler ergeben null und lassen den Fachcommit unverändert erfolgreich abschließen.
3. Ein echter PostgreSQL-Trigger wirft während des Outbox-Appends. Die Fachänderung und ihr verschachteltes Tab werden zurückgerollt. Auch das Revisionsinkrement verschwindet; der folgende Commit verwendet die unmittelbar nächste Nummer.
4. Die tatsächliche Funktion `replayCompletedOrder`, reine Reads, Snapshot/Delta und technische Outbox-Claim-/Retry-/ACK-/Prune-Schritte erzeugen keine Bereichsrevision. Das gilt auch für SharedStock-STARTED/CONFIRMED-/State-Zeilen und ein optimistisches Update ohne Treffer. Ein alter ACK-Token kann den inzwischen erneut geleasten Transport nicht abschließen.
5. Fünf echte Appclients lesen zunächst denselben Serializable-Snapshot. Tatsächliche PostgreSQL-Serialisierungsfehler müssen durch Wiederholungen durchlaufen werden. Alle 20 Fachschreibvorgänge bleiben genau einmal erhalten, mit lückenlosen Revisionen und je einem Change-/Outboxeintrag.
6. Ein RepeatableRead-Snapshot liest seinen Cursor, wartet auf einen konkurrierenden Commit und lädt anschließend die echte gemeinsame V1/V2-Projektion. Er enthält weiterhin den alten Fachstand zur alten Revision. Der folgende Snapshot enthält beide neuen Werte.
7. Ein separater frischer Prozess mit eigenem frisch konstruierten Appclient ruft die tatsächliche Initialisierung auf. Stream und Revision bleiben in PostgreSQL erhalten; normaler Neustart rotiert keine Generation.
8. 1.003 echte kleine Fachcommits erzeugen die Historie für Delta und Retention. Ereignisse genau 24 Stunden alt bleiben eingeschlossen, Ereignisse 24 Stunden plus eine Millisekunde alt verlangen Reset. Die Uhr ist fest; es gibt kein reales Warten auf die Zeitgrenze. Die erste Seite enthält genau 1.000 aufeinanderfolgende Ereignisse und `hasMore`, die Folgeseite genau das verbleibende Ereignis. Pruning entfernt alte Changes und alte bestätigte Zustellungen, erhält jedoch alle noch unbestätigten Outboxeinträge.
9. Revisionen oberhalb `Number.MAX_SAFE_INTEGER` bleiben als BigInt beziehungsweise dezimale Cursorstrings exakt. Die tatsächliche `rotateGeneration(expectedStreamId)` setzt eine neue Generation mit Revision null; ein veralteter erwarteter Stream scheitert. Der alte Cursor verlangt Reset. Weder Initialisierung noch Rotation öffnen `generationReady`; die Produktionsregistrierung bleibt ausdrücklich `false`.

## Gefundener Produktfehler und Grenzen

Der erste echte Installationslauf stoppte korrekt vor jedem Fachtest mit `APP_SCHEMA_PRIMARY_KEY_INVALID:StueberlRealtimeChange`. Die neuen Deskriptoreinträge erwarteten quotierte kleine PK-Namen, während PostgreSQL `pg_get_constraintdef` sie ohne Quotes liefert. Der Produktautor korrigierte ausschließlich die Deskriptorwerte für `id` beziehungsweise `scope` und aktualisierte die gebundenen Hashes. Tabellen-DDL, historische Verträge und Core-Guards wurden dafür nicht gelockert. Erst der anschließende erfolgreiche Installationslauf zählt als Fachabnahme.

Die Mitgliederauswahl ist eine feste synthetische Eingabe für die echte App-Projektion; Core-Berechtigungen, WebSocket-Ingress und Browserzustände sind nicht Bestandteil dieses PostgreSQL-Nachweises. Ebenso wird kein automatisches Restore-Completion-Protokoll behauptet: Rotation ist ausschließlich explizit geprüft, während die betriebliche Generationfreigabe gesperrt bleibt. Ein normaler Prozessstart ist kein Restore-Nachweis.

Ausführung: `node --import tsx tools/test-stueberl-realtime.ts`. Protokoll und technische Quellenbindung stehen in `stueberl-realtime.log` und `stueberl-realtime-fixture.json`. Clients und Wegwerf-PostgreSQL werden beendet, das generierte Clientverzeichnis wird entfernt. Der Runner startet weder einen Integritywrapper noch einen Produktbuild.
