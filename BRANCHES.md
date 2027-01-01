# Bonni Core – Zweige und veröffentlichter Aufbau

| Zweig | Aufgabe | Quellstruktur |
| --- | --- | --- |
| `x` | Vorbereitung und unveränderlich geprüfter Core-Bau | Native Workspaces an der bisherigen Projektwurzel |
| `main` | Zuletzt erfolgreich veröffentlichter Core plus Repository-Verwaltung | Vollständiger veröffentlichter Quellstand unter `SYSTEM/` |

Die Umstellung folgt Marios ausdrücklichen Vorgaben vom 1. Januar 2027. Sie ändert keine Runtime, installierte Datenbank, Produktkennung oder historische Herkunftsreferenz. `main` ist künftig kein parallel weitergeführter alter Core.

Die Übernahme verwendet den exakten Commit aus einem erfolgreichen `core-delegated-publish.yml`-Lauf. Sie verwendet nicht den möglicherweise inzwischen fortgeschrittenen Kopf von `x`. Release, Freigabebeleg, Tag, Version, Auftrag und Lauf werden erneut verglichen. Der Git-Tree unter `main:SYSTEM` muss exakt dem gesamten Quell-Tree des veröffentlichten Commits entsprechen. Auch die Dateimodi bleiben dadurch erhalten.

Die bisherige Historie beider Zweige bleibt vorhanden. Root-Workflows bleiben außerhalb von `SYSTEM`. Änderungen an `SYSTEM` außerhalb einer Freigabe und veraltete Veröffentlichungen werden bei der nächsten Übernahme als Konflikt behandelt. Der separat erneut ausführbare Übernahmeworkflow veröffentlicht keine Software.

Die dokumentierten ursprünglichen Abgleiche zwischen altem Core und nativer Architektur bleiben historische Nachweise. Insbesondere wird `docs/typescript-sync.json` innerhalb der freigegebenen Quelle durch die Repository-Übernahme nicht neu als fachlich abgeglichen ausgegeben. Bestehende Schnittstellen und Daten bleiben nach den Kompatibilitätsregeln erhalten.
