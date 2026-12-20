# Bonni Helfer in Bonni Core x DEV41

Bonni Helfer gibt lokalen Modulen einen passenden Prüfhinweis zur aktuellen Erfassung. Die bestehende Figur aus der Einrichtung begleitet nun auch den Vergleich von Scanergebnissen. Der Dienst arbeitet regelbasiert im Core. Er startet kein Sprachmodell, öffnet keine Netzwerkverbindung und nimmt keine Buchung, Freigabe oder Identitätsprüfung vor.

## Aufruf aus einem Modul

Das Modul benötigt wie bisher die Abhängigkeit `core.module-services`. Zusätzlich setzt es im Manifest `metadata.bonniHelfer` auf `bonni.helfer/v1`. Der Moduldienst stellt dann `services.moduleServices.helfer` zur Verfügung. Beim Start mit einem älteren Core bleibt die Eigenschaft leer. Der Aufruf erfolgt nach Aktivierung innerhalb eines verifizierten Benutzeraufrufs. Bei der Deaktivierung erlischt der Zugriff. Der Dienst ist zustandslos. Er besitzt weder Dateizugriff noch eine eigene Datenbank.

```ts
const helper = services.moduleServices.helfer;
const hint = helper?.contractVersion === 'bonni.helfer/v1'
  ? helper.advise({goal:'auto', kind:'receipt', codes:1, weakText:false, rows:[]})
  : undefined;
```

Der Aufruf übergibt den gewählten Zweck, die erkannte Art, die Anzahl von Codes, ein Merkmal für unsicheren Text und bei Tabellen höchstens 100 Paare aus Konfidenz und Zeichenunsicherheit. Der Dienst weist weitere Felder ab. Die Prüfung umfasst keine Bilder, persönlichen Daten, Codewerte oder Klartextfelder. Das Ergebnis enthält den passenden nächsten Schritt und gegebenenfalls Zeilennummern ab 1. `reviewRequired` ist immer wahr.

Bei einer automatischen Erfassung bleibt ein erkannter Beleg mit Barcode ein Beleg. Bei einem reinen Barcodeauftrag hat der Code Vorrang. Ein Hinweis auf einen Führerschein verweist zum geführten Scan in Works. Bei unklarer Zuordnung kann der Benutzer neu aufnehmen oder die Zuordnung prüfen. Ein Auftrag für eine Tabelle prüft die Zeilen unabhängig von sonstigen Codes. Der Grenzwert 70 ist ein lokaler Prüfhinweis und keine statistische Garantie.

## Einsatz und Prüfung

Die erste Anbindung verwendet CaptureAddon DEV.43. Bestehende Module ohne die Deklaration bleiben unverändert. Core und Add-on werden separat aktualisiert. Eine Änderung der Core-Datenbank ist für den Helfer nicht nötig. Zum Nachbauen im Core-Projekt nach der üblichen Einrichtung mit Node.js 24 und der vorhandenen Prisma-Konfiguration `npm ci` und `npm run build` ausführen. Die regulären Tests umfassen `node --import tsx --test tests/bonni-helfer.test.ts`.

Die Entwicklung betrifft den optionalen Moduldienst der Linie x. Die bisherige Core-Linie und der letzte geprüfte main-Stand bleiben unverändert.
