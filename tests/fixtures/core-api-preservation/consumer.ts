/**
 * Compile-only legacy caller included in tsconfig.tests.json. The application
 * side stays independent of Core DTOs. Function properties use strict argument
 * contravariance. A new required argument or a missing reply field breaks this
 * caller; additional result fields and optional inputs remain compatible.
 */
type Actor = {
  accountId: string; memberId: string | null; personId: string | null;
  type: 'MEMBER' | 'ADMIN' | 'TERMINAL'; loginName: string;
  roles: readonly string[]; permissions: readonly string[]; allowedApps: readonly string[];
  credentialRevision: number;
};
type Media = {
  id: string; moduleKey: string; kind: string; scope: string | null; url: string;
  originalFileName: string; mimeType: string; sizeBytes: number; sha256: string; createdAt: string;
};
type Session = {
  read: (name: string) => Promise<Uint8Array | null>;
  list: (prefix?: string) => Promise<string[]>;
  write: (name: string, bytes: Uint8Array) => Promise<void>;
  remove: (name: string) => Promise<void>;
};
type Caller = {
  requestIdentity: {
    current: () => Actor | null;
    requireProfiles: (profiles: readonly string[]) => Actor;
    identifyNfc: (code: string) => Promise<{
      accountId: string | null; memberId: string; personId: string; displayName: string;
      assurance: 'identification-only'; securityLevel: 'IDENTIFICATION_ONLY';
    }>;
    recordBookingSeen: (input: {memberId: string; bookingId: string; observedAt: string}) => Promise<{
      memberId: string; status: string; present: boolean | null; version: number;
      changedAt: string | null; lastSeenAt: string | null; secondsSinceLastSeen: number | null;
    }>;
  };
  members: {
    getByAccountId: (accountId: string) => Promise<{
      id: string; memberId: string; personId: string; person: {displayName: string};
      passwordRecovery: {state: 'PASSWORD_RECOVERY_LOCKED' | 'READY'};
    } | null>;
  };
  terminalAccounts: {
    reconcileDeclared: () => Promise<Array<{
      accountId: string | null; loginName: string; profileKey: string; roleKey: string;
      permissionKey: string; status: 'created' | 'reconciled' | 'conflict';
    }>>;
  };
  files: {transaction: <T>(run: (session: Session) => Promise<T>) => Promise<T>};
  media: {
    createMedia: (input: {
      kind: string; fileName: string; mimeType: string; dataBase64: string;
      scope?: string; metadata?: Record<string, unknown>;
    }) => Promise<Media>;
    readMedia: (id: string) => Promise<Media & {bytes: Buffer}>;
    removeMedia: (id: string) => Promise<{id: string; ok: boolean}>;
  };
  archive: {
    authorizeFile: (id: string, options?: {acceptMimeTypes?: string[]; requireOwner?: boolean}) =>
      Promise<{id: string; originalName: string; displayName: string; mimeType: string; sizeBytes: number}>;
    getWorkspace: () => Promise<{
      accountId: string; roots: Array<{id: string; parentId: string | null; name: string; readOnly: boolean}>;
    }>;
  };
  instanceIdentity: {get: () => Promise<{organizationId: string; tenantId: string}>};
  privateData: {
    encrypt: (subject: string, field: string, value: string | null | undefined) => string | null;
    decrypt: (subject: string, field: string, value: string | null | undefined) => string | null;
  };
  twoFactor: {
    status: () => Promise<{enabled: boolean; available: boolean; configured: boolean; sessionSatisfied: boolean}>;
    createPrivateDataChallenge: (input?: {accessScope?: string; subjectId?: string | null}) =>
      Promise<{accessScope: string; provider: string; method: 'TOTP' | 'EXTERNAL'}>;
    verifyPrivateDataChallenge: (id: string, proof: {code?: string; recoveryCode?: string; token?: string; password?: string}) =>
      Promise<{status: 'VERIFIED'; verifiedAt: Date; accountId: string}>;
  };
  domainMessages: {
    publish: (input: {
      protocol: string; correlationId?: string; idempotencyKey: string;
      sourceRecordId?: string | null; payload: Record<string, unknown>; retentionSeconds?: number;
    }) => Promise<{id: string; correlationId: string; status: string; payloadHash: string}>;
  };
  publicWeb: {readPage: (url: string) => Promise<{url: string; contentType: string; text: string}>};
  moduleServices: {
    invoke: (provider: string, id: string, version: string, operation: string, input: unknown) => Promise<unknown>;
    connectionState: (provider: string) => Promise<{installed: boolean; enabled: boolean}>;
    register: (id: string, provider: {
      version: string;
      invoke: (operation: string, input: unknown, context: {
        sourceModule: string; actorAccountId: string; assertActive(): void;
      }) => Promise<unknown>;
    }) => void;
  };
};

type Current = {
  requestIdentity: ReturnType<typeof import('../../../apps/backend/dist/platform/auth/request-identity/module-request-identity-runtime.js').createModuleRequestIdentityRuntime>;
  members: ReturnType<typeof import('../../../apps/backend/dist/platform/auth/members/module-members-runtime.js').createModuleMembersRuntime>;
  terminalAccounts: ReturnType<typeof import('../../../apps/backend/dist/platform/auth/terminal-accounts/terminal-account.service.js').createModuleTerminalAccountRuntime>;
  files: ReturnType<typeof import('../../../apps/backend/dist/core/files/module-files-runtime.js').createModuleFilesRuntime>;
  media: ReturnType<typeof import('../../../apps/backend/dist/core/media/module-media-runtime.js').createModuleMediaRuntime>;
  archive: ReturnType<typeof import('../../../apps/backend/dist/core/archive/module-archive-runtime.js').createModuleArchiveRuntime>;
  instanceIdentity: ReturnType<typeof import('../../../apps/backend/dist/core/instance-identity/module-instance-identity-runtime.js').createModuleInstanceIdentityRuntime>;
  privateData: ReturnType<typeof import('../../../apps/backend/dist/platform/security/crypto/module-private-data-runtime.js').createModulePrivateDataRuntime>;
  twoFactor: ReturnType<typeof import('../../../apps/backend/dist/platform/security/two-factor/module-two-factor-runtime.js').createModuleTwoFactorRuntime>;
  domainMessages: ReturnType<typeof import('../../../apps/backend/dist/core/domain-messages/domain-message-runtime.js').createStagedModuleDomainMessageRuntime>['runtime'];
  publicWeb: ReturnType<typeof import('../../../apps/backend/dist/core/http/public-web.js').createModulePublicWebRuntime>;
  moduleServices: import('../../../apps/backend/dist/core/module-services/module-services-runtime.js').ModuleServicesPort;
};

type Accepts<Actual extends Caller> = Actual;
export type PreservedCalls = Accepts<Current>;

// Negative and additive controls verify the direction of the check.
type Rejects<Compatible extends false> = Compatible;
type ChangedWeb<Port> = Omit<Current, 'publicWeb'> & {publicWeb: Port};
type Page = {url: string; contentType: string; text: string};
type NewRequirement = ChangedWeb<{readPage: (url: string, token: string) => Promise<Page>}>;
type RemovedField = ChangedWeb<{readPage: (url: string) => Promise<Omit<Page, 'text'>>}>;
type Extension = ChangedWeb<{readPage: (url: string, locale?: string) => Promise<Page & {locale: string}>}>;
type MandatoryArgumentMustFail = Rejects<NewRequirement extends Caller ? true : false>;
type MissingTextMustFail = Rejects<RemovedField extends Caller ? true : false>;
type AdditionalFieldMustPass = Accepts<Extension>;
