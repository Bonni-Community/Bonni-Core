# Gemeinsame FTP-/SFTP-Karte · Core DEV50

19. Dezember 2026. Kleine Änderung der vorbereiteten Verbindungsoberfläche auf Grundlage von DEV49. Kein Einbau auf einem Server und kein FTP-/FTPS-/SFTP-Zugriff.

Unter Neue Verbindungen gibt es eine gemeinsame Karte **FTP / SFTP**. Im Formular wird das Protokoll gewählt: FTPS (TLS), SFTP (SSH) oder FTP. Die bisher getrennte SFTP-Karte entfällt; es gibt insgesamt zwölf Anbieter-Karten.

FTPS bleibt die Vorauswahl. Ohne einen ausdrücklich eingetragenen Port zeigt FTP/FTPS den Port 21 und SFTP den Port 22. Ein selbst eingegebener Port bleibt beim Protokollwechsel erhalten; ebenso Name, Server, Benutzername, Passwort und Ordner. Protokollwechsel bedeutet kein Zurücksetzen des Formulars.

Die gemeinsame Karte ist weiterhin ausdrücklich als Einrichtungsvorschau gekennzeichnet. Verbinden bleibt deaktiviert; in diesem Schritt entsteht keine FTP-/FTPS-/SFTP-Anbindung. Die vorhandenen echten SMB- und Nextcloud-Zweige sind fachlich unverändert.

Die Registerkarten Meine Verbindungen · Bonni-Freigaben · Neue Verbindungen, Mobilgeräte und das obere X bleiben erhalten. Es kommt kein unterer Schließen-Button hinzu.

## Prüfung

Die vorhandenen Anbieteranzahl-Erwartungen wurden von 13 auf 12 angepasst. Es wurden für diese kleine reversible Oberflächenänderung keine neuen Tests angelegt. Vollständiger Bau und Workspace-Typprüfung bestehen. Alle 186 vorhandenen Frontend-Tests bestehen ohne Fehler oder übersprungene Fälle; Protokolle stehen unter `docs/verification/connections-dev50`. Die unabhängige lesende Prüfung bestätigt die Portvorgaben, den Erhalt der Eingaben und die weiterhin deaktivierte Vorschau.

Die vollständigen DEV49-Backend-/Datenbank-/Browsernachweise werden als historische Grundlage mitgeliefert und nicht als erneut ausgeführte DEV50-Prüfungen ausgegeben. Der dokumentierte main-Abgleich wird nicht vorgerückt; die eingefrorene Herkunft bleibt unverändert. Ein bearbeitbarer main-Zweig ist in dieser Arbeitskopie weiterhin nicht vorhanden.
