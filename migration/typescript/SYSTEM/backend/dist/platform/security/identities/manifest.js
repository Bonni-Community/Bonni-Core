export function validateIdentitiesManifest(manifest) {
    const declared = Array.isArray(manifest.dependsOn) && manifest.dependsOn.includes("core.identities");
    const profiles = manifest.metadata?.identitiesAccessProfiles;
    if (!declared && profiles === undefined)
        return [];
    const errors = [];
    if (!declared)
        errors.push("metadata.identitiesAccessProfiles benötigt dependsOn core.identities.");
    if (!Array.isArray(profiles) || !profiles.length || profiles.length > 50 || profiles.some(profile => typeof profile !== "string" || !/^[a-z][a-z0-9-]{0,79}$/.test(profile)) || new Set(profiles).size !== profiles.length) {
        errors.push("metadata.identitiesAccessProfiles ist ungültig.");
    }
    else {
        const localProfiles = (Array.isArray(manifest.metadata?.accessProfiles) ? manifest.metadata.accessProfiles : []).filter((profile) => profile.usage === "local").map((profile) => profile.key);
        if (profiles.some(profile => !localProfiles.includes(profile)))
            errors.push("Identitätszugriff benötigt ausdrücklich deklarierte lokale Zugriffsprofile.");
    }
    return errors;
}
