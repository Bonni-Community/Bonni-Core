# Vereinsübernahme DEV43 →0.1.24: geschlossener Quellentwurf

Stand31.12.2026. Dieser Zusatz ist **keine ausführbare Gesamtmigration und keine Livefreigabe**. Er bewahrt vorhandene Vereinsdaten und Zugänge als verbindliches Ziel; ein Freshinstall ist kein Ersatz. Umgebung `test` ist ausgeschlossen.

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
- Read-only Domainadapter für exaktfünf ausgewählte Core-Opsdateien (vier unveränderte Originaldateien und die getrennte Erweiterung der beiden Einkaufsprotokolle) und genau drei zukünftige UTC-Defaults; keine Änderung vorhandener Zeitwerte oder Typen.
- Tatsächlich beobachtete Absenz der19 neuen Stüberltabellen aus gebundenen Zielpaketbytes. Keine erfundene frühere Generation oder RestoreReceipt.
- Exakte Owner-/ACL-/Definitionsbindung für `public.InventoryRecord` und `public.TreeRecord`. Die Rawmetadaten bleiben gebunden. PostgreSQL vergleicht Schema-, Tabellen-, Spalten- und Indexrechte im selben Read-only-Snapshot als sortierte Grantor-/Grantee-/Privileg-/Grantoption-Tupel. Nur identische Rechte dürfen trotz unterschiedlicher ACL-Arrayreihenfolge beziehungsweise NULL-/Defaultdarstellung passieren; Besitzer und übrige Definitionen bleiben exakt. Der private Nativeparticipant-Zusatz akzeptiert nur ein im Prozess gebrandetes Admissionobjekt für exaktbeide beobachteten Targets. Ohne dieses Objekt gelten die ursprünglichen strikten Regeln unverändert; CoreAuth, Capture-SQL und Corejournalreplay bleiben erhalten.
- Dateiprofil v2 mit genau storage/runtime/modules/licenses, vollständiger expliziter Klassifizierung sowie unveränderter Pfadzuordnung. `profile.sourceInventorySha256` bindet den vollständigen Forest; `sourceEvidence.fileInventorySha256` bindet dessen geordnete DATA-Projektion. Alte rohe Dateihashes werden nicht als neue Metadateninventare umgedeutet. Node misst Bytes, UID/GID, Mode und Links; der unabhängige Host prüft zusätzlich echte Xattrs und den gesamten Forest. Lizenzdateien bleiben Daten.
- Normaler Install-/Aktivierungslebenszyklus als UID/GID1000 über eine Root-owned OS-Pipe, zweckgebundene Nonce, tatsächlichen Rootparent und unabhängige Originalsignaturprüfung. Dieser Baustein ist syntaktisch geprüft, noch nicht als Promoteadapter freigeschaltet.

## Ausdrücklich geschlossene Restgates

`rehearse` verbindet die konkreten Clonebausteine. Die Legacyquelle besitzt keine native Appgeneration. Ihr besonderer Nativeparticipant misst alle 19 Namen im tatsächlichen Restoreziel erneut und bindet unveränderte owning Zielpaketbytes, den Original-Nativeplan und die tatsächliche CompletionReceipt. `scopes` bleibt leer; `legacyAbsences` erzeugt keine historische Generation oder Scope-/Receiptzeile. Erst Original-Nativeverify, erneute Sicherheitsprüfung und vollständige Originalzeilen-/Credential-/Publicrechtebeobachtung erlauben eine im Prozess gebrandete OID-Neubindung. Kopierte Wirebelege bleiben gesperrt.

Die festen Phasen `preserved`, `injected-failure` und `old-runtime-probe` besitzen getrennte private Request-/Control-/Gatepfade. Ein Retry derselben Phase behält seine Requestidentität. Ein abgeschlossener Request darf keine spätere Phase ersetzen. `VEREIN_LEGACY_NATIVE_RESTORE_ADMITTED=false` bleibt geschlossen, bis der gesamte Root-gebundene Ablauf samt Wiederanlauf abgenommen wurde. Echte Lowerdriver-Dumps, -Restores, CompletionReceipts und neue OIDs allein sind keine Rootfreigabe. Der persistente Original-Recoveryweg ist noch eine ausdrückliche Ausführungslücke.

`prepare-seal` kann erst nach vier vollständigen privaten Rehearsalphasen einen gebundenen, nicht ausführbaren OriginalRuntime-Probeauftrag schreiben. Ein Prefix ist ausdrücklich kein vollständiger Rehearsalbeleg. Das tatsächliche alte DEV43-Image samt owning Auth-/Probeentry ist lokal nicht verfügbar. Ein tatsächlicher alter Runtime-/Login-/Rollbacknachweis darf deshalb weder erfunden noch durch eine Versionsausgabe ersetzt werden. Ein dritter Netzteilnehmer während der Zwei-Peer-Lease ist ausgeschlossen.

`seal` endet mit `VEREIN_TRANSITION_ORIGINAL_RUNTIME_PROBE_REQUIRED`. `promote` endet mit `VEREIN_TRANSITION_EXECUTABLE_PROMOTION_NOT_ADMITTED`. Recoverybefehle enden mit `VEREIN_TRANSITION_ORIGINAL_NATIVE_RECOVERY_ADAPTER_REQUIRED`. Der Stageadapter sperrt zusätzlich seinen direkten Promotezweig. Ein normaler neuer Installreceipt, Dateitausch und fertige idempotente Livepromotion sind noch nicht implementiert. Nach möglicher DBmutation bleibt die Sperre erhalten; ein Dateirücktausch wird nicht als Datenbankrestore ausgegeben.

Reale Vereins-608-Tabellen-/Datei-/ACL-/Credentialbeobachtungen, vollständige signierte Profile, originale Zielsignaturen und die Abnahme des alten Runtimewegs fehlen als Produktionsinputs. Weder ein syntaktisch gültiges Journal noch ein Host-Audithash oder ein `{ok:true}` ersetzt sie. `MANAGED_INSTALLATION_ADMITTED=false` und die allgemeinen Installationsgates bleiben unverändert.

## Aktuelle lokale Nachweise

Nach einem Verlust des flüchtigen Arbeitsbereichs wurde dieser Stand gegen GitHub `ea35910b12feddd53ce5396eab982064434fdaa4` neu rekonstruiert. Alte lokale Prüfprotokolle galten nicht als erhaltene Nachweise. Die Rekonstruktion wurde frisch geprüft; bei den früher nicht vollständig gedruckten operativen Deltateilen wird keine Byteidentität behauptet.

Der fokussierte Lauf über Vertrag, Root-/Stageguards, vollständige Clonebeobachtung, operative Deltas, Domainadapter und vier Phasenfälle besteht 94 Tests ohne Skip. Der gezielte Transition-Typecheck ist erfolgreich. Acht zusätzliche Fälle führen mit echten PostgreSQL18.7-Programmen vollständige Native-Sicherungen und Restores, beide CompletionReceipts, Veröffentlichung unter neuen OIDs, erhaltene Originalgeschäftszeilen/Credentials/Publicrechte und negative Receipt-/Objekt-/Owningbyte-/Grantorfälle aus. Der Generic-Driverfall weist zwei echte Restorephasen mit verschiedenen neuen OID-Generationen nach. Die eigenen Native-Fixtures verwenden bytegenau übernommenes aktuelles App-Datenbank-/Prismamaterial mit eigenem Herkunftsinventar; dies ist keine vollständige signierte Runtimeabnahme. Flüchtige Fixtureschlüssel und Daten sind ausschließlich Testmaterial. Der ursprüngliche normale Restorepfad bleibt strikt. Backend-/Gesamtprüfung muss nach dem finalen Sourcefreeze erfolgen.

Die Gesamtmigration, reale Vereinsdaten, Root-Containerlauf, ursprüngliche Signaturen, alter Runtimeprobe und Livepromotion sind damit nicht geprüft. Dieser Entwurf darf als Quellstand publiziert werden; er darf nicht als fertiges Vereinsinstallationspaket bezeichnet werden.
