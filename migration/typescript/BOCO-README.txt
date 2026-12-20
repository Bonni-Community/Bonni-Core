Bonni Core – BoCo-Build-Kontext für Strukturrevision 2

Dieses Paket enthält den tatsächlich verwendeten Core-Quellteil der Revision 2,
BOCO-BUILD.json, das Dateiprüfsummenverzeichnis und die abschließend korrigierten
Dateien Dockerfile.boco und Dockerfile.boco.dockerignore.

Die Build-Konfiguration baut Frontend und Backend neu. Sie verwendet vorhandene
Node-/PostgreSQL-Binärdateien aus dem früheren BoCo-Image. Deshalb ist dieses ZIP
kein allgemeines Installationspaket und kein signiertes Core-Release.
Es enthält keine produktiven Datenbanken, Kennwörter oder Server-Schlüssel.
Apps und das separat installierte Serververwaltungs-Modul werden nicht eingebaut.

Voraussetzungen auf dem Build-Rechner:
- Docker mit BuildKit, AMD64, Zugriff auf die npm-Paketquelle
- das bisherige lokale Image unter dem im Dockerfile genannten Tag
- erwartete Image-ID dieses Basisimages:
  sha256:f6da1e2cb52cc098706296c349bd56da016f5c1a12b312dc72f319a98a5160f3

Vor dem Nachbau die Image-ID mit docker image inspect kontrollieren.
Aus dem entpackten Verzeichnis wurde mit dieser Konfiguration gebaut:

docker build -f Dockerfile.boco --build-arg BOCO_SOURCE_SHA256=f1a25845fb7aa6e156493be07be28f3c981a8170a2a4e7918c428e851b46a748 -t bonni-core:0.1.22-struktur-r2-f1a25845fb7a .

Das ursprüngliche Quellarchiv hat SHA-256:
f1a25845fb7aa6e156493be07be28f3c981a8170a2a4e7918c428e851b46a748

Der Build ist wegen externer Paketquellen und Build-Zeitpunkten nicht als
bitidentisch reproduzierbar zugesichert. Die laufende geprüfte Image-ID ist:
sha256:79c381746d37fbfa1be1f5380debded567955bcc66a4330705c4e87ae689eee2

Korrekturen der separaten Build-Konfiguration:
1. Testdateien in den Build-Stufen wieder zulassen; 22 Frontend- und 56
   Backend-Tests bestanden, 13 Datenbanktests übersprungen.
2. Native Update-Runner-.mjs-Dateien zusätzlich nach dist/system/update-runner
   kopieren, damit die kompilierten Importe beim Start auflösbar sind.

Eine erneute Installation oder Umstellung wird durch dieses Paket nicht ausgelöst.
Für eine Umstellung sind ein aktuelles Backup und Prüfungen auf einer getrennten
Kopie erforderlich. Der beiliegende Bericht beschreibt die durchgeführte
Aktualisierung und den noch offenen, gekürzten Start-Diagnoseeintrag.
