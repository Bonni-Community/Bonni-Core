import { IDENTITIES_CONTRACT, IdentityError } from "./service.js";
// The manifest and authority are supplied by Core's loader. No caller-supplied
// account, role, member or application field is ever accepted by this port.
export function createModuleIdentityRuntime(moduleKey, profileValues, service, authority, withWriteLock = work => work(), assertModuleActive = () => { }) {
    if (!/^(app|addon|plugin|bridge)\.[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(moduleKey))
        throw new IdentityError("IDENTITY_MODULE_INVALID", 503);
    if (!Array.isArray(profileValues) || !profileValues.length || profileValues.length > 50 || profileValues.some(profile => typeof profile !== "string" || !/^[a-z][a-z0-9-]{0,79}$/.test(profile)) || new Set(profileValues).size !== profileValues.length)
        throw new IdentityError("IDENTITY_PROFILES_INVALID", 503);
    const scope = Object.freeze({ moduleKey, profiles: Object.freeze([...profileValues]) });
    const actor = async () => {
        const value = await authority.requireProfiles(scope.profiles);
        if (!value || typeof value !== "object" || !Reflect.get(value, "accountId"))
            throw new IdentityError("IDENTITY_UNAUTHENTICATED", 401);
        return value;
    };
    return Object.freeze({
        contractVersion: IDENTITIES_CONTRACT,
        identify: async (code) => {
            assertModuleActive();
            return withWriteLock(async () => {
                assertModuleActive();
                const currentActor = await actor();
                assertModuleActive();
                const identity = await service.identify(code, currentActor, scope);
                assertModuleActive();
                return identity;
            });
        },
        get: async (identityId) => {
            assertModuleActive();
            const currentActor = await actor();
            assertModuleActive();
            const identity = await service.get(identityId, currentActor, scope);
            assertModuleActive();
            return identity;
        },
    });
}
