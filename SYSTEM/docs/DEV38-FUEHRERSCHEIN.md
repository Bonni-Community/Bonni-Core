# Bonni Core x DEV38 · Persönlicher Führerscheinabgleich

**Einrichtung**
Aktive Linie x auf Basis DEV37. Für die Zuordnung ist das zusätzliche Modell DrivingLicenseBinding im Core-Schema erforderlich. Bei einer bestehenden Installation die additive SQL-Datei apps/backend/ops/migrations/20261213-driving-license.sql im Core der Testumgebung berücksichtigen. Sie legt nur die neue Tabelle und zwei eindeutige Indizes an. Beim Neuaufbau erzeugt der reguläre Datenbank-Bootstrap das Modell. Die Referenz des Zweigs main blieb auf dem bisherigen Stand.

**Benutzerverwaltung**
In Benutzer ein persönliches Hauptkonto öffnen, dann Konto und Führerschein · Works wählen. Eine andere Person mit SYSTEM_ADMIN prüft Original und Person und trägt die elf Zeichen von Feld 5 zweimal ohne „5.“ ein. Die Nummer wird nicht wieder angezeigt. Bei neuer Karte Nummer ändern, bei Wegfall Entfernen wählen. Es gibt keine Übernahme aus dem Scan. Das eigene Konto, dieselbe Person, Unterkonten, technische und Sandbox-Konten sind für die Erstzuordnung gesperrt.

**Ablauf**
Mit dem persönlichen Works-Zugang in Fahrzeuge den Scan starten. Kamera im Bonni-Fenster erlauben. Die Anmeldung und die Works-Berechtigung werden im Backend geprüft. Der Dialog liest die Vorderseite vor und nach dem Kippen, gleicht die Rückseite mit sechs Zeichen ab und prüft dann den Vergleichswert aus allen elf Zeichen. Abbruch, fehlende Zuordnung, unterschiedliche Zeichen oder Ausfall ergeben keine persönliche Bestätigung. Das Dialogergebnis löst keine Fahrzeugfreigabe aus.

**Technik**
Die Benutzernummer und die Bilder verlassen den Browser nicht im Klartext. Ein reproduzierbarer SHA-256-Vergleichswert wird für die Prüfung an Bonni gesendet. Dieser Wert ist personenbezogen. Bonni hinterlegt einen mit MASTER_KEY abgeleiteten HMAC zusammen mit Konto, Person, Version und Änderungszeit. Nach einem Schlüsselwechsel ohne Übernahme ist eine erneute Zuordnung erforderlich. Die Datenbank beschränkt Konto, Person und Vergleichswert jeweils auf eine Zuordnung. Das Löschen von Person oder Konto entfernt die Bindung. Der Scan erstellt weder eine Ausleihentscheidung noch einen Nachweis der Echtheit oder einer Fahrerlaubnis.

**Pflege**
Der Quellcode für Dialog, Bildauswertung und OCR liegt ausschließlich in CaptureAddon. Das versionierte Browserpaket in apps/frontend/public/capture-addon/dev41 ist ein Build-Ergebnis. Im Capture-Frontend nach dem Build mit Node.js 24 und dem Befehl `node scripts/export-works.ts /Pfad/zum/Core/apps/frontend` erneuern. Der Start erfolgt im Bonni-Fenster aus dem eingebetteten Works-Modul. Keine Änderung der Rechte des Modulrahmens. Nur der lokale OCR-Worker bekommt die für WebAssembly erforderliche Richtlinie.

**Prüfung**
Build, TypeScript, Backend und Frontend, Integration mit temporärem PostgreSQL und echte HTTP-Aufrufe für Anlegen, Lesen, Abgleich, Dubletten, Ersetzen und Entfernen. Die neuen Tests stehen in tests/rights-and-integrations.integration.ts. Ein separater Browserlauf prüft das Zusammenspiel des Works-Fahrzeugbereichs und des Bonni-Modulrahmens mit simulierten Bildern und Testantworten. Eine Installation auf BoCo und Tests mit echten Dokumenten waren kein Bestandteil dieses Laufs.
