export type CloudProvider = "onedrive" | "google" | "dropbox" | "box";
export const CLOUD_PROVIDERS: readonly CloudProvider[] = ["onedrive", "google", "dropbox", "box"];
export type CloudConfig = { name: string; provider: CloudProvider; folder: string; readOnly: boolean };
export type CloudTokens = { accessToken: string; refreshToken?: string; expiresAt?: string; tokenType: "Bearer" };
export type CloudEntry = { name: string; path: string; type: "file" | "directory"; size: number; modifiedAt: string | null; etag?: string; unsupported?: boolean };
export type CloudTrail = { name: string; path: string };
export type CloudListing = { entries: CloudEntry[]; trail: CloudTrail[] };
export type CloudProbeResult = { ok: true; checkedAt: string };
export const CLOUD_FOLDERS_DELETE = false;
const MESSAGES = {
 CLOUD_CONFIG_INVALID: "Die Cloud-Verbindungsdaten sind ungültig.",
 CLOUD_PATH_INVALID: "Der Cloud-Pfad ist ungültig.",
 CLOUD_PROVIDER_UNAVAILABLE: "Dieser Cloud-Anbieter ist noch nicht eingerichtet.",
 CLOUD_AUTH_FAILED: "Die Cloud-Anmeldung ist abgelaufen oder wurde abgewiesen. Bitte verbinde das Konto erneut.",
 CLOUD_ACCESS_DENIED: "Der Cloud-Anbieter hat diese Aktion nicht erlaubt.",
 CLOUD_NOT_FOUND: "Die Datei oder der Ordner wurde nicht gefunden.",
 CLOUD_TARGET_EXISTS: "Am Ziel ist bereits ein Eintrag mit diesem Namen vorhanden.",
 CLOUD_NAME_AMBIGUOUS: "Der Dateiname ist mehrmals vorhanden. Wähle den gewünschten Eintrag in der Ordneransicht.",
 CLOUD_PRECONDITION_FAILED: "Die Datei wurde inzwischen geändert. Lade die Ansicht erneut.",
 CLOUD_READ_ONLY: "Diese Cloud-Verbindung ist schreibgeschützt.",
 CLOUD_DIRECTORY_DELETE_UNSUPPORTED: "Das Löschen ganzer Cloud-Ordner ist hier noch nicht verfügbar.",
 CLOUD_UNSUPPORTED: "Dieser Eintrag oder diese Aktion wird hier nicht unterstützt.",
 CLOUD_FILE_TOO_LARGE: "Die Datei darf höchstens 25 MiB groß sein.",
 CLOUD_OUTPUT_LIMIT: "Die Antwort des Cloud-Anbieters ist zu groß.",
 CLOUD_RESPONSE_INVALID: "Die Antwort des Cloud-Anbieters konnte nicht sicher gelesen werden.",
 CLOUD_HOST_FORBIDDEN: "Diese Cloud-Adresse ist nicht zugelassen.",
 CLOUD_DNS_FAILED: "Die Cloud-Adresse konnte nicht aufgelöst werden.",
 CLOUD_TLS_FAILED: "Das HTTPS-Zertifikat des Cloud-Anbieters konnte nicht bestätigt werden.",
 CLOUD_REDIRECT_REJECTED: "Die Cloud hat auf eine nicht zugelassene Adresse verwiesen.",
 CLOUD_TIMEOUT: "Der Cloud-Anbieter hat nicht rechtzeitig geantwortet.",
 CLOUD_BUSY: "Die Cloud-Verbindungen sind ausgelastet. Bitte versuche es erneut.",
 CLOUD_RATE_LIMITED: "Der Cloud-Anbieter nimmt momentan zu viele Anfragen entgegen. Bitte versuche es später erneut.",
 CLOUD_NETWORK_FAILED: "Der Cloud-Anbieter ist momentan nicht erreichbar.",
 CLOUD_OPERATION_FAILED: "Die Cloud-Aktion ist fehlgeschlagen.",
} as const;
export type CloudErrorCode = keyof typeof MESSAGES;
export class CloudClientError extends Error {
 readonly statusCode: number;
  readonly retryWithManual = false;
 constructor(readonly code: CloudErrorCode) {
  super(MESSAGES[code]); this.name = "CloudClientError";
  this.statusCode = code === "CLOUD_AUTH_FAILED" ? 401 : ["CLOUD_ACCESS_DENIED", "CLOUD_HOST_FORBIDDEN", "CLOUD_READ_ONLY"].includes(code) ? 403
   : code === "CLOUD_NOT_FOUND" ? 404 : ["CLOUD_TARGET_EXISTS", "CLOUD_NAME_AMBIGUOUS", "CLOUD_PRECONDITION_FAILED"].includes(code) ? 409
    : ["CLOUD_CONFIG_INVALID", "CLOUD_PATH_INVALID"].includes(code) ? 400 : ["CLOUD_UNSUPPORTED", "CLOUD_DIRECTORY_DELETE_UNSUPPORTED"].includes(code) ? 405
     : ["CLOUD_FILE_TOO_LARGE", "CLOUD_OUTPUT_LIMIT"].includes(code) ? 413 : code === "CLOUD_TIMEOUT" ? 504
      : code === "CLOUD_RATE_LIMITED" ? 429 : ["CLOUD_BUSY", "CLOUD_PROVIDER_UNAVAILABLE"].includes(code) ? 503 : 502;
 }
}
export interface CloudProviderTransport {
 probe(config: CloudConfig, tokens: CloudTokens): Promise<CloudProbeResult>;
 list(config: CloudConfig, tokens: CloudTokens, path: string): Promise<CloudListing>;
 download(config: CloudConfig, tokens: CloudTokens, path: string): Promise<Buffer>;
 upload(config: CloudConfig, tokens: CloudTokens, path: string, bytes: Uint8Array): Promise<void>;
 mkdir(config: CloudConfig, tokens: CloudTokens, path: string): Promise<void>;
 rename(config: CloudConfig, tokens: CloudTokens, from: string, to: string): Promise<void>;
 remove(config: CloudConfig, tokens: CloudTokens, path: string, kind: "file" | "directory"): Promise<void>;
}
export type CloudTransport = CloudProviderTransport;
