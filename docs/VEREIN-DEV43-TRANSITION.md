# Vereinsübernahme DEV43 →0.1.24: geschlossener Quellentwurf

Stand30.12.2026. Dieser Zusatz ist **keine ausführbare Gesamtmigration und keine Livefreigabe**. Er bewahrt vorhandene Vereinsdaten und Zugänge als verbindliches Ziel; ein Freshinstall ist kein Ersatz. Umgebung `test` ist ausgeschlossen.

Der Vertrag erlaubt ausschließlich Core `0.1.22-x-DEV43` → `0.1.24` sowie `app.stueberlapp` `0.2.2-x-DEV31+a` → `0.0.6`. Der normale Appinstaller und seine Downgradeabwehr bleiben geschlossen. Die historische21-Dateien-Reviewbasis und ihre damaligen Prüfungen sind als Herkunft separat dokumentiert; sie gelten nicht als heutige Containerabnahme.

## Geschützte Eingänge

`verein-transition-cli.mjs` akzeptiert ausschließlich feste Positionsargumente:

```
verify <rehearse|prepare-seal|seal|recover-rehearsal|promote|recover> <operationId>
<rehearse|prepare-seal|seal|recover-rehearsal|promote|recover> <operationId>
```

Vor privaten Profilen, Konfiguration und Datenbankimports stehen Linux-Rootidentität, ursprünglicher CoreIntegrity-Bootstrap, ursprünglicher geschützter APP-INSTALL-TRUST, zweckgetrennte RELEASE-Intentprüfung, tatsächliche Ziel-CoreIntegrity-/Programmbindung und originale RELEASE-/APP:STUEBERLAPP-Paketprüfung. Fremde Loader-/Debuggeroptionen sind ausgeschlossen. Es gibt keine neuen Trustkeys, Signaturersatzwerte oder manipulierte historischen Signaturen. Der Quellnachweis heißt ausdrücklich `legacy-digest-operator-attested/v1`.

Der signierte Intent bindet den kanonischen Supervisorplan (`migration.supervisorPlanSha256`), die Domainpolicy (`migration.legacyDomainPolicySha256`), alle Quelldigests und den vollständigen Übergangscode. Der v2-Plan trennt tatsächliche Clone-/Live-CIDs, Netze und Profilidentitäten. Profile enthalten keinen Intenthash, der einen zirkulären Signaturbezug erzeugen würde. Jede Mutation verlangt anschließend eine Root-private, höchstens20Sekunden gültige Hostlease, erneute Prüfung der tatsächlichen eigenen Namespaces/Initstartidentität und der unveränderten Supervisorbytes.

Der Holder darf endlich auf noch fehlende readonly Inputs warten: seine tatsächliche Namespaceidentität muss bereits existieren, bevor sie in einen signierten Plan aufgenommen werden kann. Daraus entsteht keine DB- oder Ausführungsautorität.

## Vorhandene konkrete Bausteine

- Rootissuer, feste CLI, endlicher Holder, kanonische Rollen-/Planbindung und frischer Hostzaun.
- Originale Appdoppelsignatur, bisheriger Receipt/Sequence, sichere ZIP-Extraktion, komplette Delegateprüfung, First-Party-Provenienz und Original-AppSchemaUpgrade mit Replayprüfung.
- Read-only Domainadapter für exaktvier originale Core-Opsdateien und genau drei zukünftige UTC-Defaults; keine Änderung vorhandener Zeitwerte oder Typen.
- Tatsächlich beobachtete Absenz der19 neuen Stüberltabellen aus gebundenen Zielpaketbytes. Keine erfundene frühere Generation oder RestoreReceipt.
- Exakte Owner-/ACL-/Definitionsbindung für `public.InventoryRecord` und `public.TreeRecord`. Der private Nativeparticipant-Zusatz akzeptiert nur ein im Prozess gebrandetes Admissionobjekt für exaktbeide beobachteten Targets. Ohne dieses Objekt gelten die ursprünglichen strikten Regeln unverändert; CoreAuth, Capture-SQL und Corejournalreplay bleiben erhalten.
- Dateiprofil v2 mit genau storage/runtime/modules/licenses, vollständiger expliziter Klassifizierung sowie unveränderter Pfadzuordnung. `profile.sourceInventorySha256` bindet den vollständigen Forest; `sourceEvidence.fileInventorySha256` bindet dessen geordnete DATA-Projektion. Alte rohe Dateihashes werden nicht als neue Metadateninventare umgedeutet. Node misst Bytes, UID/GID, Mode und Links; der unabhängige Host prüft zusätzlich echte Xattrs und den gesamten Forest. Lizenzdateien bleiben Daten.
- Normaler Install-/Aktivierungslebenszyklus als UID/GID1000 über eine Root-owned OS-Pipe, zweckgebundene Nonce, tatsächlichen Rootparent und unabhängige Originalsignaturprüfung. Dieser Baustein ist syntaktisch geprüft, noch nicht als Promoteadapter freigeschaltet.

## Ausdrücklich geschlossene Restgates

`rehearse` verbindet die konkreten Clonebausteine. Die erhaltene Legacyquelle besitzt keine native Appgeneration. Ihr kompletter NativeRestore braucht noch eine echte Scope-Absence-Completion und eine nach erneuter tatsächlicher Beobachtung erlaubte OID-Wiederbindung. Die bestehende operative Normalisierung verlangt bisher einen echten owning Appscope. Dieser Unterschied wird nicht durch künstliche State-/Scope-/Receiptzeilen verdeckt. Wiederherstellung und zweite Runde bleiben hier geschlossen, bis der spezielle Vertrag vollständig abgenommen ist.

`prepare-seal` kann erst nach vier vollständigen privaten Rehearsalphasen einen gebundenen, nicht ausführbaren OriginalRuntime-Probeauftrag schreiben. Ein Prefix ist ausdrücklich kein vollständiger Rehearsalbeleg. Das tatsächliche alte DEV43-Image samt owning Auth-/Probeentry ist lokal nicht verfügbar. Ein tatsächlicher alter Runtime-/Login-/Rollbacknachweis darf deshalb weder erfunden noch durch eine Versionsausgabe ersetzt werden. Ein dritter Netzteilnehmer während der Zwei-Peer-Lease ist ausgeschlossen.

`seal` endet mit `VEREIN_TRANSITION_ORIGINAL_RUNTIME_PROBE_REQUIRED`. `promote` endet mit `VEREIN_TRANSITION_EXECUTABLE_PROMOTION_NOT_ADMITTED`. Recoverybefehle enden mit `VEREIN_TRANSITION_ORIGINAL_NATIVE_RECOVERY_ADAPTER_REQUIRED`. Der Stageadapter sperrt zusätzlich seinen direkten Promotezweig. Ein normaler neuer Installreceipt, Dateitausch und fertige idempotente Livepromotion sind noch nicht implementiert. Nach möglicher DBmutation bleibt die Sperre erhalten; ein Dateirücktausch wird nicht als Datenbankrestore ausgegeben.

Reale Vereins-608-Tabellen-/Datei-/ACL-/Credentialbeobachtungen, vollständige signierte Profile, originale Zielsignaturen und die Abnahme des alten Runtimewegs fehlen als Produktionsinputs. Weder ein syntaktisch gültiges Journal noch ein Host-Audithash oder ein `{ok:true}` ersetzt sie. `MANAGED_INSTALLATION_ADMITTED=false` und die allgemeinen Installationsgates bleiben unverändert.

## Aktuelle lokale Nachweise

39/39 Vertrag-/Rootissuer-/Planrollen-/Dateiprofil-/Prefixprüfungen erfolgreich,0skip; gezielter Transition-Typecheck erfolgreich. Der Domainadapter wurde separat mit45/45 echten isolierten PG18-Prüfungen erfolgreich getestet,0skip: originalevier Opsdateien und originales AppSchemaUpgrade tatsächlich ausgeführt und erneut idempotent geprüft. Flüchtige Fixtureschlüssel und synthetische Daten sind ausschließlich Testmaterial. Ein fehlendes gebautes Stageartefakt war beim früheren direkten Stageguard-Aufruf noch sichtbar; die tatsächliche Backend-/Gesamtprüfung muss nach dem finalen Sourcefreeze erfolgen.

Die Gesamtmigration, reale Vereinsdaten, Root-Containerlauf, ursprüngliche Signaturen, alter Runtimeprobe und Livepromotion sind damit nicht geprüft. Dieser Entwurf darf als Quellstand publiziert werden; er darf nicht als fertiges Vereinsinstallationspaket bezeichnet werden.
