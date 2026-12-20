export const STUEBERL_X_VERSION = '0.2.2a-x-DEV2' as const;
export const STUEBERL_X_PACKAGE_VERSION = '0.2.2-x-DEV2+a' as const;
export const STUEBERL_X_MODULE_ID = 'stueberlapp-x' as const;
export const STUEBERL_X_BRANCH = 'x' as const;
export const CORE_X_TESTED_VERSION = '0.1.22-x-DEV22' as const;
export const REQUIRED_CORE_CAPABILITIES = ['database', 'identity', 'people', 'module-manager', 'hub'] as const;
export type CapabilityState = 'native' | 'domain-only' | 'pending';
export type Capability = Readonly<{ id: string; label: string; state: CapabilityState }>;
export const STUEBERL_CAPABILITIES: readonly Capability[] = Object.freeze([
  { id: 'api', label: 'NestJS / Fastify mit Eingabeprüfung', state: 'native' },
  { id: 'core-handshake', label: 'Versions- und Fähigkeitsprüfung gegen Core-x', state: 'native' },
  { id: 'bar-draft', label: 'Offene Artikelauswahl mit Mengen und MHD-Zuordnung', state: 'native' },
  { id: 'event-scope', label: 'Geltungsbereich für Einsatznachträge prüfen', state: 'native' },
  { id: 'notebook-rules', label: 'Klärungsgruppen und Stornoregeln als Fachbibliothek', state: 'domain-only' },
  { id: 'event-corrections', label: 'Nachtragsablauf mit Transaktions- und Prüfports', state: 'domain-only' },
  { id: 'assumptions', label: 'Bierdeckelübernahmen mit getrennten Abhängigkeiten', state: 'domain-only' },
  { id: 'database', label: 'Core-x-Datenbereiche und PostgreSQL', state: 'pending' },
  { id: 'identity', label: 'Core-x-Anmeldung, Rollen und Rechte', state: 'pending' },
  { id: 'sales', label: 'Echte Buchungen, Bierdeckel und Kassenabschluss', state: 'pending' },
  { id: 'warehouse', label: 'Gemeinsame Produkte, Lager und Pfand', state: 'pending' },
  { id: 'kontor', label: 'Rechnungen, Korrekturen und Kontor-Anbindung', state: 'pending' },
  { id: 'frontend', label: 'Vollständige bestehende Oberfläche an x anbinden', state: 'pending' },
].map(item => Object.freeze(item as Capability)));

export type StueberlInfo = Readonly<{
  product: 'StüberlApp'; moduleId: typeof STUEBERL_X_MODULE_ID; branch: 'x';
  version: typeof STUEBERL_X_VERSION; framework: 'NestJS'; httpAdapter: 'Fastify';
  coreLine: 'x'; stage: 'parallel-development'; featureParity: false;
}>;
export type CoreCompatibility = Readonly<{
  reachable: boolean; protocolCompatible: boolean; versionTested: boolean; operationalReady: false;
  code: 'CORE_UNREACHABLE' | 'CORE_LINE_UNSUPPORTED' | 'CORE_RESPONSE_INVALID' | 'CORE_VERSION_UNTESTED' | 'CORE_CAPABILITIES_PENDING' | 'APP_MIGRATION_INCOMPLETE';
  coreVersion?: string; missingCapabilities: readonly string[];
}>;
export type MhdOffer = Readonly<{ receiptMovementId: string; offeredAt: string; maxQuantity: number }>;
export type SelectionProduct = Readonly<{ id: string; _mhdPromotion?: MhdOffer }>;
export type SelectionPromotion = Readonly<{ kind: 'MHD'; receiptMovementId: string; offeredAt: string; quantity: number }>;
export type SelectionLine = Readonly<{ product: SelectionProduct; quantity: number; salesPromotion?: SelectionPromotion }>;
