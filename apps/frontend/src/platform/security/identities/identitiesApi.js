import { apiRequest } from "../../../system/api/apiClient.js";
const base = "/api/system/user/identities";
const options = { allowFailover: false, sensitive: true, cache: "no-store" };
export const listIdentities = (token, query = "", after = "", signal) => apiRequest(`${base}?${new URLSearchParams({ ...(query ? { q: query } : {}), ...(after ? { after } : {}) })}`, { ...options, token, signal });
export const createIdentity = (token, displayName, operationId = crypto.randomUUID()) => apiRequest(base, { ...options, token, method: "POST", body: { displayName }, headers: { "Idempotency-Key": operationId } });
export const listIdentityCodes = (token, identityId, signal) => apiRequest(`${base}/${encodeURIComponent(identityId)}/codes`, { ...options, token, signal });
export const issueIdentityCode = (token, identityId, input) => apiRequest(`${base}/${encodeURIComponent(identityId)}/codes`, { ...options, token, method: "POST", body: input });
export const displayIdentityCode = (token, identityId, codeId) => apiRequest(`${base}/${encodeURIComponent(identityId)}/codes/${encodeURIComponent(codeId)}/display`, { ...options, token, method: "POST", body: {} });
export const revokeIdentityCode = (token, identityId, codeId) => apiRequest(`${base}/${encodeURIComponent(identityId)}/codes/${encodeURIComponent(codeId)}/revoke`, { ...options, token, method: "POST", body: {} });
export const identifyPersonCode = (token, code) => apiRequest(`${base}/identify`, { ...options, token, method: "POST", body: { code } });
export function identityErrorMessage(error) {
  const code = error?.code || error?.data?.code;
  return ({ IDENTITY_NOT_FOUND: "Die Identität ist nicht mehr verfügbar.", IDENTITY_CODE_UNAVAILABLE: "Dieser Code ist ungültig, abgelaufen oder gesperrt.", IDENTITY_CODE_INVALID: "Der Code wurde nicht erkannt. Bitte vollständig einlesen.", IDENTITY_EXPIRY_INVALID: "Bitte ein gültiges Ablaufdatum in der Zukunft wählen.", IDENTITY_LOCAL_TIME_INVALID: "Diese Uhrzeit gibt es wegen der Zeitumstellung nicht. Bitte eine andere Uhrzeit wählen.", IDENTITY_CODE_LIMIT: "Es sind bereits zehn aktive QR-Codes zugeordnet. Bitte einen bisherigen Code sperren.", IDENTITY_FORBIDDEN: "Für diese Aktion fehlt die Berechtigung.", IDENTITY_TRY_LATER: "Bitte kurz warten und erneut versuchen.", ERASURE_SUBJECT_FROZEN: "Diese Identität wird gerade gelöscht und kann nicht verwendet werden." })[code] || "Die Aktion konnte nicht abgeschlossen werden. Bitte erneut versuchen.";
}
