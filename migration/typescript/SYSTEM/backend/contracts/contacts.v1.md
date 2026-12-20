# Gemeinsame Kontakte — bonni.contacts/v1

Core besitzt Kontakte, Gruppen, Aktenvorlagen und Verbindungen. Der Einstieg in
der Core-Oberfläche ist `Kontakte` im Control Center. Fach-Apps verwenden dieselben
Kontakt-IDs über `dependsOn: ["core.contacts"]` und `services.contacts` oder einen
eigenen Backend-Adapter vor `/api/contacts`. Eine konkrete Umstellung bestehender
Kontor- und anderer App-Daten ist kein Bestandteil dieses Core-Änderungsstands.

## Identitäten und Accounts

- Jede Kontaktakte erhält eine unveränderliche UUIDv4, abgesichert durch einen
  Primärschlüssel. Vorhandene Person-, Mitglieds- und Account-IDs bleiben erhalten.
- Ein Personen-Kontakt referenziert genau eine vorhandene oder neu angelegte
  `Person`. `Person.accounts` bleibt eine 1:n-Beziehung. Die Kontaktverwaltung
  schreibt weder Accounts noch Rollen, Passwörter, Sitzungen oder Account-Links.
- Personen-Namen und Standardwerte E-Mail/Telefon/Geburtsdatum stammen aus der
  vorhandenen `Person`, sodass keine zweite Mitglieder-Stammdatenkopie entsteht.
- Familien und Organisationen sind eigenständige Kontaktarten. Verbindungen sind
  keine Gruppenmitgliedschaften, Besitznachweise für Accounts oder Zugriffsrechte.
- Gast/Mitglied einer Kontaktgruppe beschreibt die Zugangs-Eignung und die
  kopierte Vorlage. `proposedPermissions` ist ausschließlich ein Vorschlag für
  eine separate, autorisierte Kontoanlage. Es erzeugt kein Konto, ändert keinen
  bestehenden Vereinsstatus und gewährt keinerlei Berechtigung. Die bestehende
  Mitglieder- und Accountverwaltung bleibt für diese Vorgänge maßgeblich.
- Kontakt löschen markiert nur die Kontaktakte als gelöscht. Person, Mitglied und
  sämtliche Accounts bleiben bestehen. Die letzte aktive Kontaktakte entfernt
  auch ihre Gruppe aus der Oberfläche. Tombstones verhindern erneuten Import.
- Eine ausdrücklich im bestehenden Core ausgeführte endgültige Person-Löschung
  darf weiterhin funktionieren: Sie entfernt die abhängige Kontaktakte und deren
  Verbindungen per FK-Cascade. Die Richtung gilt niemals vom Kontakt zur Person.

## Zugriff und Konsistenz

Nur verifizierte interaktive MEMBER-/ADMIN-Identitäten mit `contacts.read` bzw.
`contacts.write` (oder bestehender Administratorrolle) dürfen den Port nutzen.
Leserecht gewährt kein Schreibrecht. Das Manifest allein gewährt keinen Zugriff;
Terminals, anonyme Anfragen und Kontaktgruppen können keine Rechte erteilen.
Die API gibt keine Account-Zugangsdaten, Sitzungen oder Rollen zurück.

Mutationen laufen in serialisierbaren Transaktionen. Kontakt-, Personen- und
Vorlagenversionen verhindern das Überschreiben paralleler Änderungen. Ein
Recovery-Lock auf einem beliebigen Account der betroffenen Person blockiert die
Mutation. Vorlagenänderung und Kontaktwerte werden gemeinsam gespeichert oder
gemeinsam zurückgerollt. Kontaktmutationen werden nicht in die JSON-Notfallqueue
übernommen und nicht vom Client an ein Ersatzbackend wiederholt.

## Gruppen und Vorlagen

Die Standardvorlage enthält Vorname/Nachname als Basis und keine zusätzlichen
Felder. Neue Gruppen erhalten eine eigene Vorlagenkopie; Änderungen betreffen
alle Kontaktakten dieser Gruppe. Eigene Werte bleiben je Kontakt getrennt.
Felder besitzen stabile IDs, Typ, Bezeichnung und Abstand (0/16/32 px). Ein
bestehender Feldtyp darf nicht unter derselben ID umgedeutet werden. Entfernte
Felder werden ausgeblendet; ihre alten Werte bleiben intern erhalten.

Der explizite, wiederholbare Import `/import-people` übernimmt bestehende Personen
seitenweise, genau einmal je Person. Technische Konten werden ausgelassen. Die
schreibberechtigte Oberfläche führt den Import beim Öffnen aus; reine Leser
führen keine Schreibvorgänge aus. Der Import erstellt keine Accounts.

## Verbindungen und Erweiterungen

Eine Kante wird einmal gespeichert und mit der jeweils umgekehrten Bezeichnung
angezeigt. Mehrere Eltern, Familienzugehörigkeiten und Firmenbeteiligungen sind
möglich; es gibt keinen einzelnen festen Eltern-Zeiger. Unveränderte Kanten
behalten ihre IDs. Selbstverbindungen und doppelte Kanten werden abgewiesen.

Fach-Apps speichern ihre eigenen Abrechnungsdaten oder genealogischen Quellen in
ihrem eigenen Datenbereich mit der gemeinsamen Kontakt-ID als Referenz. Eine
vollständige Ahnenforschung einschließlich GEDCOM-Import gehört in eine separate
Erweiterung. Kontakt-IDs sind nur technische Referenzen und werden in der
normalen Oberfläche nicht angezeigt.

## API

- `GET /api/contacts?query=...&cursor=...&limit=100`: Live-Suche und Seitennavigation.
- `GET/POST /api/contacts/groups`: Gruppen lesen/erstellen und Vorlage kopieren.
- `PUT /api/contacts/groups/:id/template`: gemeinsame Vorlage mit erwarteter Revision.
- `GET/POST /api/contacts`, `GET/PUT /api/contacts/:id`: Kontaktakten.
- `GET /api/contacts/:id/deletion`: aktuelle Löschfolgen und bestätigte Revisionen.
- `DELETE /api/contacts/:id`: nur mit erwarteter Kontakt- und Gruppenrevision.
- `POST /api/contacts/import-people`: wiederholbarer Personenabgleich.
- `POST /api/contacts/csv/preview`: CSV prüfen, Spaltenzuordnung und Treffer anzeigen, ohne Kontakte zu schreiben.
- `POST /api/contacts/csv/import`: ausgewählte Zeilen atomar importieren; Wiederholungen derselben Import-ID erzeugen keine Duplikate.

## CSV über die Plus-Schaltfläche

Bei leerem Suchfeld bietet das große Plus `Kontakt erstellen` und `CSV importieren`.
Bei gefülltem Suchfeld bleibt es ein X zum Leeren der Suche.
Der Import unterstützt UTF-8 und Windows-1252 sowie Semikolon, Komma und Tabulator,
auch mit Anführungszeichen, eingebetteten Zeilenumbrüchen und leeren Feldern.
Grenzen: 500 KB, 500 Datensätze, 80 Spalten, 10.000 Zeichen je Feld.

Vor dem Import werden Zielgruppe, Kontaktart und Spaltenzuordnung angezeigt.
Spalten lassen sich auslassen, auf bestehende Felder abbilden oder als neue
Textfelder zur gemeinsamen Gruppenvorlage hinzufügen. Datumsfelder akzeptieren
ISO-Daten und Tag.Monat.Jahr. Ungültige Zeilen sind nicht auswählbar. Mögliche
Namens-/E-Mail-Treffer bleiben zunächst abgewählt und können ausdrücklich als
neue, getrennte Datensätze übernommen werden; sie werden niemals zusammengeführt.
CSV-IDs oder Zugangsangaben werden nicht als System-IDs oder Account-Berechtigungen
übernommen. Neue CSV-Gruppen sind Gastgruppen ohne Benutzerzugang. Accounts und
vorhandene Kontakte bleiben unverändert. Rohdateien werden nicht im Audit gespeichert.

Die gesamte Auswahl einschließlich neuer Gruppenvorlagen wird in einer einzigen
Transaktion gespeichert. Die erwartete Vorlagenrevision verhindert einen Import
gegen eine inzwischen geänderte Vorlage. Die Import-ID und ein Inhaltsfingerabdruck
im Audit schützen Wiederholungen nach einer verlorenen Antwort vor Doppelanlage.

## Prüfung

Backend: `npm run build:code`. Datenbanktests benötigen eine **entbehrliche lokale**
PostgreSQL-Datenbank `contacts_test` mit `schema=core`; der Test setzt ausschließlich
dieses Testschema zurück. Andere Datenbanknamen und entfernte Hosts werden
abgewiesen. Aufruf:

```
CONTACTS_TEST_DATABASE_URL='postgresql://TESTUSER@127.0.0.1:5432/contacts_test?schema=core' npm run test:contacts
```

Die Tests spielen das additive SQL zweimal auf den alten Core-Schemastand ein,
vergleichen die Account-Tabellendefinition und prüfen eine Person mit drei
Accounts einschließlich Rollen, Sitzungen und bestätigter Account-Verknüpfung.
Weitere Fälle: Recovery-Lock eines Unteraccounts, konkurrierende Bearbeitung,
Vorlagenkopie/Transaktions-Rollback, Familien-/Firmenkanten und letzte Gruppe.

Frontend: `npm run test:contacts` und `npm run build`. Die Interaktionstests prüfen
Live-Suche/Plus-zu-X, gefüllte Felder, Abbrechen, atomaren Vorlagen-Speicheraufruf
und die ausdrückliche Löschbestätigung für die letzte Person einer Gruppe.
