import { z } from "zod";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
export const IDENTITIES_CONTRACT = "bonni.identities/v1";
export const IDENTITY_CODE_PREFIX = "BONNI:IDENTITY:v1:";
export class IdentityError extends Error {
    code;
    statusCode;
    constructor(code, statusCode = 400) {
        super(code);
        this.code = code;
        this.statusCode = statusCode;
        this.name = "IdentityError";
    }
}
const fail = (code, status = 400) => { throw new IdentityError(code, status); };
const publicCodeFields = { id: true, personId: true, label: true, createdAt: true, expiresAt: true, revokedAt: true, lastUsedAt: true };
const personFields = { id: true, displayName: true, member: { select: { id: true, status: true } } };
function identityView(person) {
    return Object.freeze({ identityId: person.id, personId: person.id, displayName: person.displayName, memberId: person.member?.id ?? null, memberStatus: person.member?.status ?? null });
}
function id(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(value))
        return fail("IDENTITY_ID_INVALID");
    return value;
}
function text(value, maximum) {
    if (typeof value !== "string" || !value.trim() || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value))
        return fail("IDENTITY_INPUT_INVALID");
    return value.trim();
}
function manager(actor) {
    if (!actor?.accountId)
        return fail("IDENTITY_UNAUTHENTICATED", 401);
    if (actor.permissions?.includes("auth.users.write") || actor.permissions?.includes("SYSTEM_ADMIN") || actor.roles?.some(role => ["ADMIN", "SYSTEM_ADMIN", "SYSTEM.ADMIN"].includes(role.toUpperCase())))
        return;
    return fail("IDENTITY_FORBIDDEN", 403);
}
function operator(actor, scope) {
    if (!scope)
        return manager(actor);
    if (!actor?.accountId)
        return fail("IDENTITY_UNAUTHENTICATED", 401);
    const kind = scope.moduleKey.split(".")[0], slug = scope.moduleKey.replaceAll(".", "-");
    const roleKind = kind === "addon" ? "add-on" : kind === "plugin" ? "plug-in" : kind;
    if (!/^(app|addon|plugin|bridge)\.[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(scope.moduleKey) || !scope.profiles.length)
        return fail("IDENTITY_FORBIDDEN", 403);
    if (!scope.profiles.some(profile => actor.permissions?.includes(`module.${slug}.${profile}`) || actor.roles?.includes(`access:${roleKind}:${slug}:${profile}`)))
        return fail("IDENTITY_FORBIDDEN", 403);
}
function hashCode(code, key) {
    if (key.length < 24)
        return fail("IDENTITY_KEY_UNAVAILABLE", 503);
    return createHmac("sha256", key).update("bonni:identity-code:v1\0" + code).digest("hex");
}
function renderableCode(credentialId, key) {
    if (key.length < 24)
        return fail("IDENTITY_KEY_UNAVAILABLE", 503);
    return IDENTITY_CODE_PREFIX + createHmac("sha256", key).update("bonni:identity-display:v1\0" + credentialId).digest("base64url");
}
export function normalizeIdentityCode(value) {
    if (typeof value !== "string" || value.length > 200)
        return fail("IDENTITY_CODE_INVALID");
    const code = value.trim();
    if (!/^BONNI:IDENTITY:v1:[A-Za-z0-9_-]{43}$/.test(code))
        return fail("IDENTITY_CODE_INVALID");
    return code;
}
/** Core-owned Person registry. Apps receive references, never the Prisma client. */
export function createIdentityService(db, key, options = {}) {
    const now = options.now || (() => new Date());
    const renderQr = async (code) => options.qr ? options.qr(code) : (await import("qrcode")).toDataURL(code, { errorCorrectionLevel: "M", margin: 4, width: 320 });
    const windows = new Map();
    function rate(actor) {
        const time = now().getTime();
        for (const [actorId, entry] of windows)
            if (entry.until <= time)
                windows.delete(actorId);
        let entry = windows.get(actor.accountId);
        if (!entry) {
            if (windows.size >= 5000)
                return fail("IDENTITY_TRY_LATER", 429);
            windows.set(actor.accountId, entry = { until: time + 60_000, count: 0 });
        }
        if (++entry.count > 120)
            return fail("IDENTITY_TRY_LATER", 429);
    }
    async function audit(tx, event, actor, targetId, targetType = "SecurityIdentityCode") {
        await tx.auditLog.create({ data: { category: "SECURITY", event, result: "SUCCESS", accountId: actor.accountId, targetType, targetId } });
    }
    async function transaction(work, retryCreationCollision = false) {
        for (let attempt = 0;; attempt++) {
            try {
                return await db.$transaction(work, { isolationLevel: "Serializable" });
            }
            catch (error) {
                const code = error && typeof error === "object" ? Reflect.get(error, "code") : undefined;
                // PostgreSQL may abort one of two legitimate concurrent scans or
                // creations. Retry the entire rolled-back transaction, never just
                // its audit or final write. Only idempotent creation retries P2002.
                if (code !== "P2034" && !(retryCreationCollision && code === "P2002"))
                    throw error;
                if (attempt >= 3)
                    return fail("IDENTITY_TRY_LATER", 429);
                await new Promise(resolve => setTimeout(resolve, 10 * (attempt + 1)));
            }
        }
    }
    return Object.freeze({
        contractVersion: IDENTITIES_CONTRACT,
        async listPeople(input = {}, actor) {
            manager(actor);
            const query = input.query === undefined || input.query === "" ? "" : text(input.query, 160);
            const after = input.after ? id(input.after) : null;
            const rows = await db.person.findMany({ where: { ...(query ? { displayName: { contains: query, mode: "insensitive" } } : {}), ...(after ? { id: { gt: after } } : {}) }, select: personFields, orderBy: { id: "asc" }, take: 51 });
            return { identities: rows.slice(0, 50).map(identityView), nextCursor: rows.length > 50 ? rows[49].id : null };
        },
        async createPerson(input, actor, operationId) {
            manager(actor);
            if (!input || Object.keys(input).some(field => field !== "displayName"))
                return fail("IDENTITY_INPUT_INVALID");
            const displayName = text(input.displayName, 160);
            if (operationId !== undefined && (typeof operationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(operationId)))
                return fail("IDENTITY_INPUT_INVALID");
            const personId = operationId ? "identity-" + hashCode(`create-person:${actor.accountId}:${operationId}`, key).slice(0, 40) : null;
            return transaction(async (tx) => {
                if (personId) {
                    const previous = await tx.person.findUnique({ where: { id: personId }, select: personFields });
                    if (previous) {
                        if (previous.displayName !== displayName)
                            return fail("IDENTITY_REQUEST_CHANGED", 409);
                        await options.assertPersonAvailable?.(personId);
                        return identityView(previous);
                    }
                }
                const person = await tx.person.create({ data: { ...(personId ? { id: personId } : {}), displayName }, select: personFields });
                await audit(tx, "IDENTITY_CREATED", actor, person.id, "Person");
                return identityView(person);
            }, personId !== null);
        },
        async get(identityId, actor, scope) {
            operator(actor, scope);
            await options.assertPersonAvailable?.(id(identityId));
            const person = await db.person.findUnique({ where: { id: id(identityId) }, select: personFields });
            if (!person)
                return fail("IDENTITY_NOT_FOUND", 404);
            return identityView(person);
        },
        async listCodes(identityId, actor) {
            manager(actor);
            const personId = id(identityId);
            await options.assertPersonAvailable?.(personId);
            if (!await db.person.findUnique({ where: { id: personId }, select: { id: true } }))
                return fail("IDENTITY_NOT_FOUND", 404);
            return db.securityIdentityCode.findMany({ where: { personId }, select: publicCodeFields, orderBy: { createdAt: "desc" } });
        },
        async issueCode(identityId, input, actor) {
            manager(actor);
            if (!input || Object.keys(input).some(field => !["label", "expiresAt"].includes(field)))
                return fail("IDENTITY_INPUT_INVALID");
            const personId = id(identityId), label = text(input.label, 80), time = now();
            await options.assertPersonAvailable?.(personId);
            const expiresAt = input.expiresAt == null ? null : new Date(input.expiresAt);
            if (expiresAt && (!z.iso.datetime({ offset: true }).safeParse(input.expiresAt).success || !Number.isFinite(expiresAt.getTime()) || expiresAt <= time))
                return fail("IDENTITY_EXPIRY_INVALID");
            const credentialId = "medium-" + randomBytes(16).toString("hex");
            const code = renderableCode(credentialId, key);
            const codeHash = hashCode(code, key);
            // Render before committing: rendering failures never leave a hidden code.
            const qrCodeDataUrl = await renderQr(code);
            const credential = await transaction(async (tx) => {
                const time = now();
                if (expiresAt && expiresAt <= time)
                    return fail("IDENTITY_EXPIRY_INVALID");
                if (!await tx.person.findUnique({ where: { id: personId }, select: { id: true } }))
                    return fail("IDENTITY_NOT_FOUND", 404);
                if (await tx.securityIdentityCode.count({ where: { personId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: time } }] } }) >= 10)
                    return fail("IDENTITY_CODE_LIMIT", 409);
                const row = await tx.securityIdentityCode.create({ data: { id: credentialId, personId, codeHash, label, expiresAt }, select: publicCodeFields });
                await audit(tx, "IDENTITY_CODE_ISSUED", actor, row.id);
                if (expiresAt && expiresAt <= now())
                    return fail("IDENTITY_EXPIRY_INVALID");
                return row;
            });
            return { credential, code, qrCodeDataUrl };
        },
        async displayCode(identityId, credentialId, actor) {
            manager(actor);
            await options.assertPersonAvailable?.(id(identityId));
            return transaction(async (tx) => {
                const row = await tx.securityIdentityCode.findFirst({ where: { id: id(credentialId), personId: id(identityId) }, select: { ...publicCodeFields, codeHash: true } });
                if (!row || row.revokedAt || row.expiresAt && row.expiresAt <= now())
                    return fail("IDENTITY_CODE_UNAVAILABLE", 403);
                const code = renderableCode(row.id, key), expected = Buffer.from(hashCode(code, key));
                const actual = Buffer.from(row.codeHash);
                if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
                    return fail("IDENTITY_CODE_UNAVAILABLE", 403);
                const qrCodeDataUrl = await renderQr(code);
                if (row.expiresAt && row.expiresAt <= now())
                    return fail("IDENTITY_CODE_UNAVAILABLE", 403);
                const { codeHash, ...credential } = row;
                await audit(tx, "IDENTITY_CODE_DISPLAYED", actor, row.id);
                if (row.expiresAt && row.expiresAt <= now())
                    return fail("IDENTITY_CODE_UNAVAILABLE", 403);
                return { credential, code, qrCodeDataUrl };
            });
        },
        async revokeCode(identityId, credentialId, actor) {
            manager(actor);
            await options.assertPersonAvailable?.(id(identityId));
            return transaction(async (tx) => {
                const row = await tx.securityIdentityCode.findFirst({ where: { id: id(credentialId), personId: id(identityId) }, select: publicCodeFields });
                if (!row)
                    return fail("IDENTITY_CODE_NOT_FOUND", 404);
                if (!row.revokedAt) {
                    await tx.securityIdentityCode.update({ where: { id: row.id }, data: { revokedAt: now() } });
                    await audit(tx, "IDENTITY_CODE_REVOKED", actor, row.id);
                }
                return { revoked: true };
            });
        },
        async identify(input, actor, scope) {
            operator(actor, scope);
            rate(actor);
            if (typeof input !== "string" || input.length > 200)
                return fail("IDENTITY_CODE_INVALID");
            if (!input.trim().startsWith(IDENTITY_CODE_PREFIX)) {
                if (!options.nfc)
                    return fail("IDENTITY_CODE_INVALID");
                if (!/^(?:BONNI:(?:NFC|MEMBER):|[0-9A-Fa-f:-]{8,29}$)/i.test(input.trim()))
                    return fail("IDENTITY_CODE_INVALID");
                let resolved;
                try {
                    resolved = await options.nfc.identify(input.trim(), actor, scope?.moduleKey, scope?.profiles);
                }
                catch (error) {
                    if (error?.code === "NFC_CODE_INVALID")
                        return fail("IDENTITY_CODE_INVALID");
                    if (error?.code === "NFC_NOT_AVAILABLE")
                        return fail("IDENTITY_CODE_UNAVAILABLE", 403);
                    throw error;
                }
                await options.assertPersonAvailable?.(resolved.personId);
                const person = await db.person.findUnique({ where: { id: resolved.personId }, select: personFields });
                if (!person)
                    return fail("IDENTITY_NOT_FOUND", 404);
                return Object.freeze({ ...identityView(person), medium: "NFC_OR_BARCODE", identificationOnly: true });
            }
            const codeHash = hashCode(normalizeIdentityCode(input), key);
            return transaction(async (tx) => {
                const row = await tx.securityIdentityCode.findUnique({ where: { codeHash }, include: { person: { select: personFields } } });
                const time = now();
                if (!row || row.revokedAt || row.expiresAt && row.expiresAt <= time)
                    return fail("IDENTITY_CODE_UNAVAILABLE", 403);
                await options.assertPersonAvailable?.(row.personId);
                const usedAt = now();
                if (row.expiresAt && row.expiresAt <= usedAt)
                    return fail("IDENTITY_CODE_UNAVAILABLE", 403);
                const updated = await tx.securityIdentityCode.updateMany({ where: { id: row.id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: usedAt } }] }, data: { lastUsedAt: usedAt } });
                if (updated.count !== 1)
                    return fail("IDENTITY_CODE_UNAVAILABLE", 403);
                await audit(tx, "IDENTITY_CODE_IDENTIFIED", actor, row.id);
                if (row.expiresAt && row.expiresAt <= now())
                    return fail("IDENTITY_CODE_UNAVAILABLE", 403);
                return Object.freeze({ ...identityView(row.person), medium: "QR", identificationOnly: true });
            });
        },
    });
}
