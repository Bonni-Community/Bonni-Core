export const MANAGED_PROFILE: 'core-x-managed/v1';
export const MANAGED_BUNDLE_ROOT: '/opt/bonni-managed-core-x';
export const MANAGED_DRAFT_GATE: readonly string[];
export function managedComposeTemplate(major?:16|18): Record<string,any>;
export function parseManagedReleaseEnvironment(text:unknown): Readonly<Record<string,string>>;
export function validateManagedDraft(input: unknown): Readonly<{
  profile: typeof MANAGED_PROFILE; draftValidated: true; canInstall: boolean;
  readiness: 'admitted'|'admission-blocked'; reason: 'CORE_X_MANAGED_ADMITTED'|'CORE_X_MANAGED_DOCKER_ACCEPTANCE_REQUIRED';
}>;
