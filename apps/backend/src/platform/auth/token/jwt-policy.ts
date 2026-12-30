import jwt, { type JwtPayload } from "jsonwebtoken";
import { hkdfSync } from "node:crypto";
import { isEmergencyAdministration } from "../emergency-admin/emergency-auth-context.js";

export const EMERGENCY_ADMIN_TOKEN_AUDIENCE = "bonni.emergency-admin/v1";

function emergencyTokenSecret(secret: string) {
  return Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), "bonni.emergency-admin.jwt/v1", 32));
}

export function authenticationTokenSigningSecret(secret: string) {
  return isEmergencyAdministration() ? emergencyTokenSecret(secret) : secret;
}

export function verifyBoundedJwt(token: string, secret: string): JwtPayload {
  if (typeof token !== "string" || token.length > 8192) throw new Error("INVALID_TOKEN_SIZE");
  const unverified = jwt.decode(token);
  const emergency = unverified && typeof unverified === "object" && unverified.aud === EMERGENCY_ADMIN_TOKEN_AUDIENCE;
  if (emergency && !isEmergencyAdministration()) throw new Error("INVALID_TOKEN_AUDIENCE");
  // The untrusted audience only selects one fixed verification key. Signature
  // verification and the exact audience check still determine acceptance.
  const payload = jwt.verify(token, emergency ? emergencyTokenSecret(secret) : secret, { algorithms: ["HS256"] });
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("INVALID_TOKEN_PAYLOAD");
  // Existing sessions have no audience and remain readable on both listeners.
  // A new recovery login must never become an ordinary application session.
  if (payload.aud !== undefined && (
    payload.aud !== EMERGENCY_ADMIN_TOKEN_AUDIENCE || !isEmergencyAdministration()
  )) throw new Error("INVALID_TOKEN_AUDIENCE");
  return payload;
}

export function tokenIdentityText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 320 && !/[\x00-\x1f\x7f]/.test(value);
}

export function assertExpiringJwt(payload: JwtPayload): void {
  if (!Number.isSafeInteger(payload.exp) || Number(payload.exp) <= 0
    || payload.iat !== undefined && (!Number.isSafeInteger(payload.iat) || payload.iat < 0 || Number(payload.exp) <= payload.iat)) {
    throw new Error("INVALID_TOKEN_EXPIRATION");
  }
}
