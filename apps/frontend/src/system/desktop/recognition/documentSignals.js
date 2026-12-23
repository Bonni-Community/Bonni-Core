// bonni.document-classification/v1. No names, values, fragments or free text
// are included in the result. The bit positions are a protocol, not scores.
const FLAGS = [
  'readable', 'excluded', 'tillHeading', 'bonNumber', 'register', 'fiscal', 'payment', 'change',
  'thanks', 'itemPrices', 'amount', 'total', 'tax', 'invoiceHeading', 'invoiceNumber', 'invoiceDate',
  'serviceDate', 'due', 'invoiceTotal', 'client', 'bank', 'contractHeading', 'parties', 'sections',
  'term', 'signatures', 'subject', 'contractNumber', 'agreement', 'roles',
];

function normalized(value) {
  return value.slice(0, 64000).normalize('NFKC').toLowerCase()
    .replace(/[\u00ad\u200b-\u200f\ufeff]/gu, '')
    .replace(/[‐‑‒–—−]/gu, '-').replace(/([a-zäöüß])-\s*\r?\n\s*(?=[a-zäöüß])/gu, '$1')
    .replace(/ä/gu, 'ae').replace(/ö/gu, 'oe').replace(/ü/gu, 'ue').replace(/ß/gu, 'ss')
    .replace(/\b(?:[a-z][ \t]+){3,}[a-z]\b/gu, word => word.replace(/\s/gu, ''))
    .replace(/\b[a-z01|]{4,}\b/gu, word => word.replace(/0/gu, 'o').replace(/[1|]/gu, 'i'))
    .replace(/\br[e3]ch(?:nu|n[vü]|mu)ng/gu, 'rechnung')
    .replace(/\bk[a4][s5]{2}[ce3]nb[co0]n/gu, 'kassenbon')
    .replace(/\bvertr[a4]g/gu, 'vertrag')
    .replace(/[\t\p{Zs}]+/gu, ' ').replace(/\r\n?/gu, '\n')
    .replace(/(^|\n) +| +(?=\n|$)/gu, '$1').trim();
}

const amount = /(?:^|[^\d.,])[-+]?\s*(?:\d{1,3}(?:[. ']\d{3})+|\d{1,10})[.,]\s*[0-9o]{2}(?![\d.,])/u;
const moneyFollowing = (text, label) => {
  for (const match of text.matchAll(label)) {
    const rest = text.slice(match.index + match[0].length, match.index + match[0].length + 32);
    if (amount.test(rest)) return true;
  }
  return false;
};

function maskForPage(page) {
  const text = normalized(page);
  if (!/[a-z]{2}|\d{2}/u.test(text)) return 0;
  const lines = text.split('\n').filter(Boolean);
  const headings = lines.slice(0, 26).map(line => line.slice(0, 250)).join('\n');
  const flat = text.replace(/\s+/gu, ' ');
  const priced = lines.filter(line => amount.test(line) && /[a-z]{2}/u.test(line) &&
    !/\b(?:gesamt|summe|total|betrag|mwst|bar|karte|brutto|netto|gegeben|rueckgeld)\b/u.test(line));
  // Match a title at the start of a line, not arbitrary mentions in prose.
  const excluded = /^[*#-]* *(?:(?:unverbindliches |verbindliches )?(?:angebot(?:s[ -]?(?:nr|nummer|datum|preis))?|kostenvoranschlag|ausschreibung|offerte|lieferschein|bestellung|auftragsbestaetigung|bestellbestaetigung|gutschrift|zahlungs(?:erinnerung|aufforderung)|mahnung|kuendigung|widerruf|vertragsentwurf|entwurf|muster|stornierung|stornorechnung|pro[ -]?forma(?:[ -]?rechnung)?)\b|(?:[1-9]\. )?mahnung\b|(?:rechnung|[a-z]*vertrag|kassenbon)[ -]?(?:smuster|muster|sentwurf|entwurf|svorlage|vorlage)\b)/mu.test(headings)
    || /\b(?:kein(?:e|en)? (?:gueltige |echte |steuerliche )?(?:rechnung|vertrag|kassenbon)|(?:muster|entwurf|beispiel)[ -]?(?:rechnung|[a-z]*vertrag|kassenbon)|dies ist (?:ein|eine) (?:angebot|proforma))\b/u.test(flat);
  const tillHeading = /^(?:[*#-]+\s*)?(?:kassen[ -]?(?:bon|zettel|beleg)|kaufbeleg|einkaufsbon|barbeleg|kundenbon|quittung)(?=$|\s*(?:[#*:\-]|\d|nr\b|nummer\b|vom\b|kopie\b|duplikat\b))/mu.test(headings);
  const bonNumber = /\b(?:bon|kassenbon|beleg|transaktion)(?:[ -]?(?:nr\.?|nummer|id))?\s*[:#-]?\s*\d{2,}\b/u.test(flat);
  const register = /\b(?:kasse(?:n[ -]?(?:nr|nummer|id|platz))?|bediener|kassierer(?:in)?|filiale|terminal[ -]?id)\s*[:.#-]?\s*\d+\b/u.test(flat)
    || /\b(?:kassierer(?:in)?|bediener|kassen[ -]?id)\s*:/u.test(flat);
  const fiscal = /\b(?:tse(?:[ -]?(?:nr|id|signatur|seriennummer|transaktion))?|signaturzaehler|kassensichv|kassenseriennummer)\b/u.test(flat);
  const payment = moneyFollowing(flat, /\b(?:bar(?:zahlung)?|gegeben|ec[ -]?(?:karte|cash)|girocard|visa|maestro|mastercard|kartenzahlung|karte|kontaktlos|cash)\b/gu)
    || /\b(?:zahlung (?:per|mit) (?:karte|girocard)|kartenzahlung erfolgt|bar bezahlt)\b/u.test(flat);
  const change = moneyFollowing(flat,/\b(?:rueckgeld|ruckgeld|wechselgeld|rueckgabe|zurueck|heraus|geld zurueck)\b/gu);
  const thanks = /\b(?:vielen dank (?:fuer|fur) (?:ihren |den |deinen )?(?:einkauf|besuch)|danke (?:fuer )?(?:ihren |den |deinen )?einkauf|auf wiedersehen)\b/u.test(flat);
  const itemPrices = priced.length >= 2 || /\b\d+\s*(?:x|stueck|stk\.?|kg)\s+\d+[.,]\d{2}\b/u.test(flat);
  const total = moneyFollowing(flat, /\b(?:summe|gesamt(?:betrag|summe)?|endbetrag|total|zu zahlen|brutto)\b/gu);
  const tax = /\b(?:mwst|ust|mehrwertsteuer|umsatzsteuer|steuer|ust\.?)\b/u.test(flat) && /\d\s*%/u.test(flat);
  const invoiceHeading = /^(?:[*#-]+\s*)?(?:(?:abschlags|teil|schluss|honorar|jahres|end|sammel)[ -]?)?rechnung(?=$|\s*(?:[#*:\-]|\d|nr\b|nummer\b|vom\b|fuer\b|re[\s/-]?\d|kopie\b|duplikat\b|datum\b))/mu.test(headings);
  const invoiceNumber = /\b(?:rechnung(?:s[ -]?(?:nr\.?|nummer|no\.?|id)|[ -]+(?:nr\.?|nummer|no\.?|id))|re[ -]?nr\.?)\s*[:#-]?\s*(?=[a-z0-9./_-]{0,20}\d)[a-z0-9./_-]+/u.test(flat)
    || /^rechnung\s*[:#-]?\s*(?:[a-z]{1,6}[-/])?\d{3,}/mu.test(headings);
  const invoiceDate = /\brechnungs?[ -]?(?:datum|tag)\s*[:.-]?\s*\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/u.test(flat);
  const serviceDate = /\b(?:lieferdatum|leistungsdatum|leistungszeitraum|lieferzeitraum|leistungszeitpunkt|tag der leistung)\b/u.test(flat);
  const due = /\b(?:zahlbar (?:bis|innerhalb|sofort)|zahlungsziel|faellig (?:am|bis|innerhalb)|bitte (?:ueberweisen|zahlen) sie|zahlung bis|verwendungszweck)\b/u.test(flat);
  const invoiceTotal = moneyFollowing(flat, /\b(?:rechnungs[ -]?(?:betrag|summe|endbetrag)|offener betrag|gesamtbetrag der rechnung)\b/gu);
  const client = /\b(?:kunden[ -]?(?:nr\.?|nummer|id)|rechnungs(?:anschrift|empfaenger|adresse))\b/u.test(flat);
  const bank = /\b(?:iban\s*[:.-]?\s*)?[a-z]{2}\d{2}(?:[ -]?\d){10,24}\b/u.test(flat);
  const contractHeading = /^(?:[*#-]+\s*)?(?:(?:wohnraum|gewerbe|unter|rahmen|dienstleistungs|arbeits|miet|pacht|kauf|darlehens|versicherungs|nutzungs|leasing|liefer|werk|wartungs|mitglieds|sponsoring|ausbildungs|mobilfunk|kooperations|lizenz|leih|beratungs|dienst|anstellungs|veranstaltungs|aufhebungs|vertriebs)?[ -]?vertrag|vereinbarung)(?=$|\s*(?:[#*:\-]|\d|ueber\b|zur?\b|zwischen\b|vom\b|nr\b|fuer\b|mit\b|auf\b))/mu.test(headings);
  const parties = /\b(?:vertragsparteien|vertragspartner|zwischen .{1,225}? und |zwischen den unterzeichnenden)\b/u.test(flat);
  const sections = /§\s*\d+|\b(?:artikel|paragraph) \d+\b/u.test(flat);
  const term = /\b(?:vertragsbeginn|vertragsende|vertragsdauer|vertragslaufzeit|mietbeginn|mietdauer|laufzeit|kuendigungsfrist|ordentliche kuendigung|auf unbestimmte zeit|tritt (?:am|mit|zum) .{1,30} in kraft)\b/u.test(flat);
  const signatures = /\b(?:unterschrift(?:en)?|unterzeichnet|ort,? datum|rechtsverbindlich[e]? unterschrift)\b/u.test(flat);
  const subject = /\b(?:vertragsgegenstand|mietgegenstand|gegenstand (?:dieses |des )?(?:vertrages|vertrags|mietvertrags|der vereinbarung)|rechte und pflichten|schlussbestimmungen|salvatorische klausel|geltungsbereich)\b/u.test(flat);
  const contractNumber = /\bvertrag(?:s[ -]?(?:nummer|nr\.?)|[ -](?:nummer|nr\.?))\s*[:#-]?\s*[a-z0-9/-]*\d/u.test(flat);
  const agreement = /\b(?:wird (?:folgender |der folgende |dieser )?(?:[a-z]*vertrag geschlossen|vereinbarung getroffen)|(?:die parteien |wir )?vereinbaren (?:hiermit |folgendes)|schliessen (?:folgenden |diesen |den folgenden )?[a-z]*vertrag|wird folgendes vereinbart)\b/u.test(flat);
  const roles = [['mieter','vermieter'],['arbeitnehmer','arbeitgeber'],['kaeufer','verkaeufer'],['auftragnehmer','auftraggeber'],['paechter','verpaechter'],['darlehensnehmer','darlehensgeber'],['entleiher','verleiher']]
    .some(pair => pair.every(role => new RegExp('\\b' + role + '(?:in)?\\b','u').test(flat)));
  const signals = { readable:true, excluded,tillHeading,bonNumber,register,fiscal,payment,change,thanks,itemPrices,
    amount:amount.test(flat), total,tax,invoiceHeading,invoiceNumber,invoiceDate,serviceDate,due,invoiceTotal,client,bank,
    contractHeading,parties,sections,term,signatures,subject,contractNumber,agreement,roles };
  return FLAGS.reduce((mask, flag, index) => signals[flag] ? mask | 2 ** index : mask, 0);
}

/** Extracted page text stays in this call. No filename or other metadata is accepted. */
export function documentSignals(pages) {
  if (!Array.isArray(pages)) throw new TypeError('Seiten als Textliste erwartet.');
  const result = Array.from(pages.slice(0, 4), page => {
    if (typeof page !== 'string') throw new TypeError('Seitentext erwartet.');
    return maskForPage(page);
  });
  return { pages: result.length ? result : [0] };
}
