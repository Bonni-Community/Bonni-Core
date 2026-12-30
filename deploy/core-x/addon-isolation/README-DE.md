# Add-on-Isolation auf dem Docker-Host

Für externe Add-ons ist ein lokaler Linux-AMD64-Docker-Dienst mit AppArmor im Enforce-Modus und unprivilegierten Benutzer-Namensräumen erforderlich. Ein Docker-Desktop-/Remote-Kontext genügt für diese Hostprüfung nicht. `DOCKER_CONTEXT` hat wie beim Docker-Client Vorrang vor `DOCKER_HOST`; danach bleiben alle Probe-Aufrufe auf dem geprüften lokalen Unix-Endpunkt.

Die Richtlinie `bonni-core-addons-v1` wird ausdrücklich vom Betreiber gewählt. ABI4 gilt auf Hosts mit Userns-Mediation. ABI3 ist nur für ältere Hosts ohne diese Mediation zulässig. Es gibt keinen Wechsel auf `privileged`, `CAP_SYS_ADMIN`, `apparmor=unconfined` oder `seccomp=unconfined`.

Im vollständigen signierten Installationspaket zunächst das gebündelte Core-Image lokal laden und dessen ID aus `release.env` verwenden. Beispiel für einen ABI4-Host:

```bash
gzip -dc images/core.tar.gz | docker load
# <CORE-IMAGE-ID> durch BONNI_CORE_IMAGE_ID aus release.env ersetzen.
sudo bash addon-isolation/host-policy.sh load-profile '<CORE-IMAGE-ID>' 4
sudo bash addon-isolation/host-policy.sh check '<CORE-IMAGE-ID>' 4
```

Das Laden prüft die Hostdateien zuerst gegen die signaturgeschützten Richtlinien im Image und kompiliert sie ohne Kerneländerung. Erst danach wird das ausdrücklich gewählte Profil geladen. Die Prüfung kontrolliert die tatsächlichen Kernelmerkmale und das geladene Enforce-Profil. Fehlende Leserechte auf Securityfs erfordern den Aufruf als root.

In `.env` anschließend `BONNI_ADDON_ISOLATION_ABI=4` eintragen und `sudo bash install.sh` beziehungsweise `sudo bash install.sh offline` ausführen. Für ABI3 die entsprechende Zahl verwenden. Das zum Paket gehörende Core-Image ist auch für den Online-Installer erforderlich: Die echte Hostprobe läuft vor Registryzugriffen und Datenbankänderungen.

Die Probe erzeugt genau einen kurzlebigen Add-on-Probecontainer mit demselben unveränderlichen Image und denselben Schutzoptionen wie Core. Er erhält keine produktiven Volumes, Geheimnisse, Schlüssel, Ports oder Netzwerkverbindung. Vor seinem Start werden Name, Label, Image-ID, Benutzer und tatsächliche Docker-Konfiguration geprüft. Alle 17 Laufzeitprüfungen müssen erfolgreich sein; anschließend muss die Entfernung des eigenen Containers bestätigt werden. Erst dann entsteht ein positives JSON-Ergebnis. Ein Fehler oder eine unbestätigte Bereinigung verhindert den Installer und den Publisher.

Core, Bootstrap und App-Wartung verwenden UID/GID1000, ein schreibgeschütztes Root-Dateisystem, `cap_drop: ALL`, NoNewPrivileges, das Enforce-AppArmor-Profil und ein enges AMD64-Seccomp-Profil. Der nur im Arbeitsspeicher vorhandene Imagebereich `/run/bonni-module-images` ist ausführbar, auf 3GiB begrenzt und mit UID/GID1000 und Modus0700 privat. Persistente Add-on-Eingaben sind keine ausführbaren Laufzeitimages.

`systempaths=unconfined` ersetzt ausschließlich Dockers pauschale Proc-/Sys-Bindmasken, weil Bubblewrap0.12.0 in seinem frisch erzeugten privaten Benutzer-Namensraum den Sysctl `user.max_user_namespaces` absenken muss. Die Moby-Read-/Write-Sperren werden vollständig durch AppArmor und zusätzliche Core-Elternprüfungen ersetzt. Nur dieser genaue Sysctlpfad ist für das Setup ausgenommen; der normale Core ohne Capabilities muss weiterhin jeden Schreibzugriff darauf verweigert bekommen. Die innere Add-on-Sandbox sperrt weitere Namensräume und wendet ihren eigenen Seccomp-Filter an.

Die Quellen sind gepinnt: Bubblewrap0.12.0 (`vendor/bubblewrap/SOURCE.json`) und Moby-Profiles `seccomp/v0.2.3` (`SOURCE.json`). `node deploy/core-x/addon-isolation/generate.mjs --check` prüft die Eingaben und beide geschützten Ausgabekopien. Portable Vertrags-/Mocktests und reine Parserkompilierung ersetzen keine echte Linux-/Docker-Abnahme. Die GitHub-Prüfung verlangt ABI4-Enforce und tatsächliche native sowie Docker-Proben; ohne diese Nachweise bleibt die Veröffentlichung gesperrt.
