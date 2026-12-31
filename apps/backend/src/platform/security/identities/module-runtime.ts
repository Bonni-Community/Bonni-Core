import { IDENTITIES_CONTRACT, IdentityError, type IdentityService, type IdentityActor } from "./service.js";
type IdentityAuthority = { requireProfiles(profiles: readonly string[]): unknown | Promise<unknown> };

// The manifest and authority are supplied by Core's loader. No caller-supplied
// account, role, member or application field is ever accepted by this port.
export function createModuleIdentityRuntime(moduleKey: string, profileValues: unknown, service: Pick<IdentityService, "identify" | "get">, authority: IdentityAuthority, withWriteLock: <T>(work: () => Promise<T>) => Promise<T> = work => work(), assertModuleActive: () => void = () => {}) {
  if (!/^(app|addon|plugin|bridge)\.[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(moduleKey)) throw new IdentityError("IDENTITY_MODULE_INVALID", 503);
  if (!Array.isArray(profileValues) || !profileValues.length || profileValues.length > 50 || profileValues.some(profile => typeof profile !== "string" || !/^[a-z][a-z0-9-]{0,79}$/.test(profile)) || new Set(profileValues).size !== profileValues.length) throw new IdentityError("IDENTITY_PROFILES_INVALID", 503);
  const scope = Object.freeze({ moduleKey, profiles: Object.freeze([...profileValues] as string[]) });
  const actor = async () => {
    const value = await authority.requireProfiles(scope.profiles);
    if (!value || typeof value !== "object" || !Reflect.get(value, "accountId")) throw new IdentityError("IDENTITY_UNAUTHENTICATED", 401);
    return value as IdentityActor;
  };
  return Object.freeze({
    contractVersion: IDENTITIES_CONTRACT,
    identify: async (code: string) => {
      assertModuleActive();
      return withWriteLock(async () => {
        assertModuleActive();
        const currentActor = await actor(); assertModuleActive();
        const identity = await service.identify(code, currentActor, scope);
        assertModuleActive(); return identity;
      });
    },
    get: async (identityId: string) => {
      assertModuleActive();
      const currentActor = await actor(); assertModuleActive();
      const identity = await service.get(identityId, currentActor, scope);
      assertModuleActive(); return identity;
    },
  });
}
