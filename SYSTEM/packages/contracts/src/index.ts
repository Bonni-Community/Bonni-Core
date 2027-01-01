export const CORE_X_VERSION = '0.1.24' as const;
// Metadata stamping changes the build version, never this reviewed profile base.
export const CORE_X_REVIEWED_PROFILE_BASE = '0.1.24' as const;
export const CORE_X_BRANCH = 'x' as const;
export const CAPABILITY_STATES = ['native', 'pending'] as const;
export type CapabilityState = typeof CAPABILITY_STATES[number];

export type CoreCapability = Readonly<{
  id: string;
  label: string;
  state: CapabilityState;
}>;

export type CoreInfo = Readonly<{
  product: 'Bonni Core';
  branch: typeof CORE_X_BRANCH;
  version: typeof CORE_X_VERSION;
  language: 'TypeScript';
  framework: 'NestJS';
  httpAdapter: 'Fastify';
  stage: 'ported';
  featureParity: false;
  verificationStatus: 'baseline-tested';
}>;

export const CORE_CAPABILITIES: readonly CoreCapability[] = Object.freeze([
  { id: 'api', label: 'NestJS-/Fastify-API und HTTP-Schutz', state: 'native' },
  { id: 'health', label: 'API-Lebendprüfung und ehrlicher Bereitschaftsstatus', state: 'native' },
  { id: 'core-info', label: 'Core-Version und Entwicklungsstand', state: 'native' },
  { id: 'database', label: 'Prisma, Datenbereiche und Migrationen', state: 'native' },
  { id: 'identity', label: 'Anmeldung, Sitzungen, Rollen und Berechtigungen', state: 'native' },
  { id: 'people', label: 'Personen, Kontakte und Organisationen', state: 'native' },
  { id: 'module-manager', label: 'App-Lebenszyklus und Modulverträge', state: 'native' },
  { id: 'hub', label: 'Appübergreifende Produkte, Lager und Ressourcen', state: 'native' },
  { id: 'system', label: 'Einstellungen, Sicherung und Updates', state: 'native' },
  { id: 'integrations', label: 'Messenger, Web-Bridge und weitere Anbindungen', state: 'native' },
  { id: 'frontend', label: 'Bestehende Oberfläche mit vollständiger API-Anbindung', state: 'native' },
].map((capability) => Object.freeze(capability as CoreCapability)));
export * from './api.js';
export * from './external-addons.js';

// Domain contracts are supplied by the independently versioned Hub polyrepo.
export * from '@bonni/hub-contracts';
export * from './module-lifecycle.js';
export * from './native-modules.js';
