# Weiterbau: Notlauf und native Identitäten

Schlussprüfung am 25. Dezember 2026, ausgehend von Core 80aa9f4. Kein produktives System wurde verwendet; keine Installation, Veröffentlichung oder Produktionssignierung.

`result.json` beschreibt den endgültigen lokalen Stand. `final-unit/` enthält den finalen signierten Unitlauf einschließlich Mirror und Frontend. `final-system/` enthält die vollständige signierte Integration mit allen Phasen, den isolierten Typeaudit, Portinventar sowie gezielte Fach-/Sicherheitsprüfungen. Rohprotokolle sind im Library-Checkpoint enthalten und werden nicht zusätzlich im Gitindex versioniert.

`focused-emergency-browser/` ist ausdrücklich nur der vorbereitende gezielte Notlauflauf. Seine Integrationbooleans sind absichtlich nicht vollständig grün und dürfen nicht als vollständiger Corelauf ausgelegt werden. `native-phase/` hält ältere Teilnachweise vor dem Ausbau der Notlaufanmeldung fest.

Final: Build und Typprüfung grün; 556 Coretests mit 555 bestanden und einem bestehenden AF_UNIX-Skip; 15 Mirror- und 337 Frontendtests bestanden. Integration: 70 Backendtests, 131 HTTP-/Browserprüfungen, 65 Rechteprüfungen und 13 Notlaufprüfungen, alle erfolgreich. Der gezielte ACLlauf besteht 16/16 Fälle. Eine vorherige nicht reproduzierte Dateibeendigungsstörung ist im erhaltenen `emergency-auth-acl-teardown-failure.log` dokumentiert; die spätere streng geprüfte Bereinigung und die Abschlussläufe sind erfolgreich.

Die tatsächliche Browserabnahme nutzt die vorhandene Anmeldeseite und den vorhandenen Button zum Control Center; Frontendcode wurde nicht geändert. Neue Anmeldung braucht die maßgebliche erreichbare Core-Datenbank und den getrennten provisionierten Authzugang. Datenbankrestore und Docker-Programmrollback bleiben geschlossen. Details: NOTLAUF-VERWALTUNG.md, EMERGENCY-REPAIR-20261224.md und RESTORE-RESTLUECKEN.md. Die vollständige Bauplanbewertung steht in ../../architecture/BAUPLAN-ABSCHLUSSSTATUS-20261224.md.
