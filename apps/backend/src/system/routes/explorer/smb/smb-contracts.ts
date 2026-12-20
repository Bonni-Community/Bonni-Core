export type SmbProtocol = "auto" | "smb2" | "smb3";
export type SmbProtection = "sign" | "encrypt";
export type SmbConfig = {
  name: string;
  server: string;
  share: string;
  mode: "auto" | "manual";
  port: number;
  protocol: SmbProtocol;
  folder: string;
  protection: SmbProtection;
  readOnly: boolean;
  credentials: { username: string; password: string; domain: string };
};

export type SmbEntry = { name: string; path: string; type: "file" | "directory"; size: number; modifiedAt: string | null };
export type SmbProbeResult = { ok: true; checkedAt: string };
export type SmbErrorCode =
  | "SMB_CONFIG_INVALID" | "SMB_PATH_INVALID" | "SMB_NAME_UNSUPPORTED" | "SMB_CREDENTIAL_UNSUPPORTED"
  | "SMB_HOST_FORBIDDEN" | "SMB_DNS_FAILED" | "SMB_CLIENT_UNAVAILABLE" | "SMB_BUSY" | "SMB_TIMEOUT"
  | "SMB_REFERRAL_POLICY_REQUIRED"
  | "SMB_AUTH_FAILED" | "SMB_ACCESS_DENIED" | "SMB_SHARE_NOT_FOUND" | "SMB_NOT_FOUND" | "SMB_TARGET_EXISTS"
  | "SMB_DIRECTORY_NOT_EMPTY" | "SMB_PROTOCOL_FAILED" | "SMB_NETWORK_FAILED" | "SMB_READ_ONLY"
  | "SMB_FILE_TOO_LARGE" | "SMB_OUTPUT_LIMIT" | "SMB_LISTING_INVALID" | "SMB_DOWNLOAD_INVALID" | "SMB_OPERATION_FAILED";
export type SmbHealth = { available: boolean; client: "smbclient"; version: string | null; code?: SmbErrorCode };

const MESSAGES: Record<SmbErrorCode, string> = {
  SMB_CONFIG_INVALID: "Die SMB-Verbindungsdaten sind ungültig.",
  SMB_PATH_INVALID: "Der Pfad muss innerhalb des eingestellten SMB-Ordners liegen.",
  SMB_NAME_UNSUPPORTED: "Dieser Datei- oder Ordnername wird vom SMB-Client noch nicht unterstützt.",
  SMB_CREDENTIAL_UNSUPPORTED: "Die Zugangsdaten enthalten Zeichen, die der SMB-Client nicht verarbeiten kann.",
  SMB_HOST_FORBIDDEN: "Dieses SMB-Ziel ist durch die Serverrichtlinie gesperrt.",
  SMB_DNS_FAILED: "Der SMB-Server konnte nicht aufgelöst werden.",
  SMB_CLIENT_UNAVAILABLE: "Der Samba-SMB-Client ist auf diesem Server nicht verfügbar.",
  SMB_REFERRAL_POLICY_REQUIRED: "SMB-Client muss für die vertrauenswürdige NAS-Umgebung freigegeben werden.",
  SMB_BUSY: "Die SMB-Verbindungen sind ausgelastet. Bitte versuche es erneut.",
  SMB_TIMEOUT: "Der SMB-Server hat nicht rechtzeitig geantwortet.",
  SMB_AUTH_FAILED: "Die Anmeldung am SMB-Server ist fehlgeschlagen.",
  SMB_ACCESS_DENIED: "Der SMB-Server hat diese Aktion nicht erlaubt.",
  SMB_SHARE_NOT_FOUND: "Die SMB-Freigabe wurde nicht gefunden.",
  SMB_NOT_FOUND: "Die Datei oder der Ordner wurde nicht gefunden.",
  SMB_TARGET_EXISTS: "Am Ziel existiert bereits eine Datei oder ein Ordner mit diesem Namen.",
  SMB_DIRECTORY_NOT_EMPTY: "Der Ordner ist nicht leer und wurde nicht gelöscht.",
  SMB_PROTOCOL_FAILED: "Die SMB-Verbindung konnte mit den gewählten Protokolleinstellungen nicht hergestellt werden.",
  SMB_NETWORK_FAILED: "Der SMB-Server ist nicht erreichbar.",
  SMB_READ_ONLY: "Diese SMB-Verbindung ist schreibgeschützt.",
  SMB_FILE_TOO_LARGE: "Die Datei überschreitet die zugelassene Größe.",
  SMB_OUTPUT_LIMIT: "Die Antwort des SMB-Servers ist zu groß.",
  SMB_LISTING_INVALID: "Die Ordnerliste des SMB-Servers konnte nicht sicher gelesen werden.",
  SMB_DOWNLOAD_INVALID: "Die SMB-Datei konnte nicht vollständig und sicher gelesen werden.",
  SMB_OPERATION_FAILED: "Die SMB-Aktion ist fehlgeschlagen.",
};

export class SmbClientError extends Error {
  readonly statusCode: number;
  readonly retryWithManual: boolean;
  constructor(readonly code: SmbErrorCode, retryWithManual = false) {
    super(MESSAGES[code]);
    this.name = "SmbClientError";
    this.statusCode = code === "SMB_TARGET_EXISTS" || code === "SMB_DIRECTORY_NOT_EMPTY" ? 409
      : code === "SMB_AUTH_FAILED" || code === "SMB_ACCESS_DENIED" || code === "SMB_HOST_FORBIDDEN" || code === "SMB_READ_ONLY" ? 403
        : code === "SMB_NOT_FOUND" || code === "SMB_SHARE_NOT_FOUND" ? 404
          : code === "SMB_FILE_TOO_LARGE" || code === "SMB_OUTPUT_LIMIT" ? 413
            : code === "SMB_CLIENT_UNAVAILABLE" || code === "SMB_BUSY" || code === "SMB_REFERRAL_POLICY_REQUIRED" ? 503
              : code === "SMB_TIMEOUT" ? 504
                : ["SMB_CONFIG_INVALID", "SMB_PATH_INVALID", "SMB_NAME_UNSUPPORTED", "SMB_CREDENTIAL_UNSUPPORTED"].includes(code) ? 400 : 502;
    this.retryWithManual = retryWithManual;
  }
}

export interface SmbTransport {
  health(): Promise<SmbHealth>;
  probe(config: SmbConfig): Promise<SmbProbeResult>;
  list(config: SmbConfig, path: string): Promise<SmbEntry[]>;
  download(config: SmbConfig, path: string): Promise<Buffer>;
  upload(config: SmbConfig, path: string, bytes: Uint8Array): Promise<void>;
  mkdir(config: SmbConfig, path: string): Promise<void>;
  rename(config: SmbConfig, from: string, to: string): Promise<void>;
  remove(config: SmbConfig, path: string, kind: "file" | "directory"): Promise<void>;
}
