import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentSignals } from '../src/system/desktop/recognition/documentSignals.js';

const receipt = 'Kassenbon\nKasse 2\nSumme 9,99 EUR\nBar 10,00\nRückgeld 0,01';
const invoice = 'Rechnung Nr. 123\nGesamtbetrag 100,00 €';
const contract = 'Mietvertrag\n§ 1 Mietgegenstand\n§ 2 Laufzeit';

test('bonni.document-classification/v1 fixes positions of the page signals independently of filenames', () => {
  assert.deepEqual(documentSignals([receipt,invoice,contract]), {pages:[3285,27649,94371841]});
  assert.deepEqual(documentSignals(['', 'Vielen Dank.', receipt, invoice, contract]), {pages:[0,1,3285,27649]});
  assert.deepEqual(documentSignals([]), {pages:[0]});
  assert.throws(() => documentSignals([null]), TypeError);
  assert.throws(() => documentSignals([{text:invoice}]),TypeError);
  assert.throws(() => documentSignals('Rechnung.pdf'), TypeError);
});

test('Personal names, contact data, invoice numbers and amounts are not sent', () => {
  const page = (name, number, euros) => name + '\n' + invoice.replace('123', number).replace('100', euros);
  const a = documentSignals([page('Andrea Muster, Musterweg 14', '10483', '549')]);
  const b = documentSignals([page('Thomas Beispiel, Bachweg 18', '72649', '321')]);
  assert.deepEqual(a,{pages:[27649]});
  assert.deepEqual(a,b);
  const flags = documentSignals([receipt + '\n' + invoice + '\n' + contract]);
  assert.ok(flags.pages.every(value => Number.isSafeInteger(value) && value>=0 && value<2**30));
});

test('OCR confusions, letter spacing, line breaks and decimals still yield recognizable headings', () => {
  assert.deepEqual(documentSignals([receipt.replace('Kassenbon','KA55ENB0N')]),{pages:[3285]});
  assert.deepEqual(documentSignals([invoice.replace('Rechnung','R E C H N U N G')]),{pages:[27649]});
  assert.deepEqual(documentSignals([contract.replace('Mietvertrag','Miet-\nvertrag')]),{pages:[94371841]});
  assert.deepEqual(documentSignals(['Absender\nRechnungsnummer: RE-918\nLeistungszeitraum Februar\nRechnungsbetrag: 42,86 €']),{pages:[345089]});
});

test('Angebote, Muster und Mahnungen tragen das Ausschlussmerkmal. Beiläufige Nennungen sind keine Überschrift.', () => {
  for (const prefix of ['Angebot','Kostenvoranschlag','Mahnung','Pro-forma-Rechnung','Mustervertrag','Auftragsbestätigung']) {
    assert.equal(documentSignals([prefix+'\n'+invoice]).pages[0] & 2, 2);
  }
  assert.deepEqual(documentSignals(['Bitte prüfen Sie die Rechnung und den Vertrag.']),{pages:[1]});
});
