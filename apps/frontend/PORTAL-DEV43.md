# Portalbereinigung DEV43

Die bisherige allgemeine Core-Seite „Mitglieder / Mein Dashboard“ ist entfernt. Persönliche Konten verwenden die Portalübersicht und öffnen ihre freigeschalteten Apps direkt. Der Benutzer-Popup enthält die normalen Einstellungen, Dokumente und Abmeldung. Der bisherige Eintrag „Mitglieder“ wird auch dann nicht mehr angezeigt, wenn ein älterer Aufrufer noch einen entsprechenden Callback übergibt.

Die nativen App-Profile bleiben erhalten. Bei einer für das Konto freigeschalteten App mit `presentation: application` wird im bestehenden MEMBER-Arbeitsbereich der deklarierte Mitgliedereinstieg an die App übergeben. StüberlApp DEV27 verwendet diesen Kontext für seine eigene Mitgliederansicht. Ein WAREHOUSE- oder Terminalprofil erhält dadurch keinen neuen MEMBER-Zugang. Die Core-Dienste für Mitglieder, Rechte und Datenschutz werden durch diese Oberflächenänderung nicht entfernt.

Die beiden früheren Helfer-App-Ziele `app.bonni-helfer` und `app.bonnihelfer` werden nicht mehr als Portal-Kacheln angeboten. Ihre alten Aufrufe und die bisherigen `/members`-Lesezeichen führen zur Portalübersicht. Die Filterung ist auf diese bekannten abgelösten Ziele begrenzt. Andere fehlende Apps behalten die bestehende Meldung zur nicht registrierten beziehungsweise nicht verfügbaren Anwendung.

Die Änderung betrifft die aktive x-Portalshell. Die historische TypeScript-Herkunftsreferenz und der dokumentierte main-Abgleichsstand wurden nicht verändert.

Prüfung: Frontend-Typprüfung und alle 56 Frontend-Tests bestanden. Sieben neue Prüfungen verwenden die tatsächlichen Komponenten UserPanel, Portalübersicht und AppShell mit begrenzten Sitzungs- und Modulfixtures. Sie prüfen entfernte Einträge, alte Lesezeichen, Portal-Rückkehr, den nativen Stüberl-MEMBER-Kontext und die erhaltene Fehlermeldung anderer Apps. Keine Live-Installation oder physische Endgeräteprüfung ausgeführt.
