import jwt, { type SignOptions } from "jsonwebtoken";
import { requireRuntimeSecret } from "../../security/crypto/runtime-secret.js";
import { assertExpiringJwt, authenticationTokenSigningSecret, EMERGENCY_ADMIN_TOKEN_AUDIENCE, tokenIdentityText, verifyBoundedJwt } from "./jwt-policy.js";
import { isEmergencyAdministration } from "../emergency-admin/emergency-auth-context.js";

export type CoreTokenPayload = {
  accountId: string;
  loginName: string;
  sessionId: string;
  credentialRevision: number;
  source?: string;
};

export class CoreTokenService {
  issueToken(payload: CoreTokenPayload) {
    const secret = getJwtSecret();

    return jwt.sign(payload, authenticationTokenSigningSecret(secret), {
      algorithm: "HS256",
      expiresIn: (process.env.JWT_EXPIRES_IN || "8h") as SignOptions["expiresIn"],
      ...(isEmergencyAdministration() ? { audience: EMERGENCY_ADMIN_TOKEN_AUDIENCE } : {}),
    });
  }

  verifyToken(token: string): CoreTokenPayload & { exp: number; aud?: string } {
    const secret = getJwtSecret();
    const payload = verifyBoundedJwt(token, secret);
    if (
      !tokenIdentityText(payload.accountId)
      || !tokenIdentityText(payload.loginName)
      || typeof payload.sessionId !== "string"
      || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,179}$/u.test(payload.sessionId)
      || !Number.isInteger(payload.credentialRevision)
      || !Number.isSafeInteger(payload.credentialRevision)
      || Number(payload.credentialRevision) < 0
    ) throw new Error("INVALID_TOKEN_SESSION_OR_CREDENTIAL_REVISION");
    assertExpiringJwt(payload);
    return payload as CoreTokenPayload & { exp: number; aud?: string };
  }
}

function getJwtSecret() {
  return requireRuntimeSecret({
    names: ["JWT_SECRET"],
    errorCode: "JWT_SECRET_MISSING_OR_WEAK",
  });
}

export const coreTokenService = new CoreTokenService();
