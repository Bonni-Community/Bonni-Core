export type TransferProtocol = "ftp" | "ftps" | "sftp";
export type TransferConfig = {
  name: string; server: string; protocol: TransferProtocol; mode: "auto" | "manual";
  port: number; ftpsMode: "explicit" | "implicit"; folder: string;
  readOnly: boolean; allowInsecure: boolean; hostFingerprint: string;
  credentials: { username: string; password: string };
};
export type TransferEntry = { name: string; path: string; type: "file" | "directory" | "symlink"; size: number; modifiedAt: string | null };
export type TransferProbeResult = { ok: true; checkedAt: string };
export type TransferHealth = { available: boolean; client: "ftp-ftps-sftp" | "ftp-ftps" | "sftp"; version: string | null };
export type TransferCapabilities = { upload: boolean; rename: boolean; folderDelete: boolean; atomicNoReplace: boolean };
export const transferCapabilities = (config: Pick<TransferConfig, "protocol">): TransferCapabilities => ({ upload: true, rename: true, folderDelete: true, atomicNoReplace: config.protocol === "sftp" });
const MESSAGES = {
  TRANSFER_CONFIG_INVALID: "Die Verbindungsdaten sind ungültig.",
  TRANSFER_PATH_INVALID: "Der Pfad muss innerhalb des eingestellten Ordners liegen.",
  TRANSFER_CREDENTIAL_INVALID: "Die Zugangsdaten sind ungültig.",
  TRANSFER_HOST_FORBIDDEN: "Dieses Serverziel ist durch die Serverrichtlinie gesperrt.",
  TRANSFER_DNS_FAILED: "Der Servername konnte nicht aufgelöst werden.",
  TRANSFER_TLS_FAILED: "Das FTPS-Zertifikat konnte nicht bestätigt werden.",
  TRANSFER_INSECURE_NOT_CONFIRMED: "Bestätige die unverschlüsselte Übertragung, um FTP zu verwenden.",
  TRANSFER_HOST_KEY_REQUIRED: "Vergleiche und bestätige zuerst den SFTP-Server-Fingerabdruck.",
  TRANSFER_HOST_KEY_MISMATCH: "Der SFTP-Server-Fingerabdruck stimmt nicht mit der gespeicherten Bestätigung überein.",
  TRANSFER_BUSY: "Die Verbindungen sind ausgelastet. Bitte versuche es erneut.",
  TRANSFER_TIMEOUT: "Der Server hat nicht rechtzeitig geantwortet.",
  TRANSFER_AUTH_FAILED: "Die Anmeldung am Server ist fehlgeschlagen.",
  TRANSFER_ACCESS_DENIED: "Der Server hat diese Aktion nicht erlaubt.",
  TRANSFER_NOT_FOUND: "Die Datei oder der Ordner wurde nicht gefunden.",
  TRANSFER_TARGET_EXISTS: "Am Ziel existiert bereits eine Datei oder ein Ordner mit diesem Namen.",
  TRANSFER_DIRECTORY_NOT_EMPTY: "Der Ordner ist nicht leer und wurde nicht gelöscht.",
  TRANSFER_SYMLINK_UNSUPPORTED: "Verknüpfungen auf dem entfernten Server werden hier nicht geöffnet.",
  TRANSFER_PRECONDITION_FAILED: "Der entfernte Eintrag hat sich geändert. Lade die Ansicht erneut.",
  TRANSFER_READ_ONLY: "Diese Verbindung ist schreibgeschützt.",
  TRANSFER_FILE_TOO_LARGE: "Die Datei überschreitet die zugelassene Größe.",
  TRANSFER_OUTPUT_LIMIT: "Die Antwort des Servers ist zu groß.",
  TRANSFER_RESPONSE_INVALID: "Die Antwort des Servers konnte nicht sicher gelesen werden.",
  TRANSFER_NETWORK_FAILED: "Der Server ist nicht erreichbar.",
  TRANSFER_PROTOCOL_FAILED: "Der Server unterstützt die gewählten Verbindungseinstellungen nicht.",
  TRANSFER_UNSUPPORTED: "Diese Aktion wird von der Verbindung nicht unterstützt.",
  TRANSFER_OPERATION_FAILED: "Die Dateiaktion ist fehlgeschlagen.",
} as const;
export type TransferErrorCode = keyof typeof MESSAGES;
export const TRANSFER_FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/u;
export function isTransferFingerprint(value: unknown): value is string {
  if (typeof value !== "string" || !TRANSFER_FINGERPRINT.test(value)) return false;
  const encoded = value.slice(7), bytes = Buffer.from(encoded, "base64");
  return bytes.length === 32 && bytes.toString("base64").replace(/=+$/u, "") === encoded;
}
export class TransferClientError extends Error {
  readonly statusCode: number;
  readonly observedFingerprint?: string;
  constructor(readonly code: TransferErrorCode, readonly retryWithManual = false, observedFingerprint?: string) {
    super(MESSAGES[code]); this.name = "TransferClientError";
    if (code === "TRANSFER_HOST_KEY_REQUIRED" && isTransferFingerprint(observedFingerprint)) this.observedFingerprint = observedFingerprint;
    this.statusCode = ["TRANSFER_TARGET_EXISTS", "TRANSFER_DIRECTORY_NOT_EMPTY", "TRANSFER_PRECONDITION_FAILED", "TRANSFER_HOST_KEY_REQUIRED"].includes(code) ? 409
      : ["TRANSFER_AUTH_FAILED", "TRANSFER_ACCESS_DENIED", "TRANSFER_HOST_FORBIDDEN", "TRANSFER_READ_ONLY", "TRANSFER_HOST_KEY_MISMATCH"].includes(code) ? 403
        : code === "TRANSFER_NOT_FOUND" ? 404 : code === "TRANSFER_UNSUPPORTED" ? 405
          : ["TRANSFER_FILE_TOO_LARGE", "TRANSFER_OUTPUT_LIMIT"].includes(code) ? 413
            : code === "TRANSFER_BUSY" ? 503 : code === "TRANSFER_TIMEOUT" ? 504
              : ["TRANSFER_CONFIG_INVALID", "TRANSFER_PATH_INVALID", "TRANSFER_CREDENTIAL_INVALID", "TRANSFER_INSECURE_NOT_CONFIRMED", "TRANSFER_SYMLINK_UNSUPPORTED"].includes(code) ? 400 : 502;
  }
}
export interface TransferTransport {
  health(): Promise<TransferHealth>;
  probe(config: TransferConfig): Promise<TransferProbeResult>;
  list(config: TransferConfig, path: string): Promise<TransferEntry[]>;
  download(config: TransferConfig, path: string): Promise<Buffer>;
  upload(config: TransferConfig, path: string, bytes: Uint8Array): Promise<void>;
  mkdir(config: TransferConfig, path: string): Promise<void>;
  rename(config: TransferConfig, from: string, to: string): Promise<void>;
  remove(config: TransferConfig, path: string, kind: "file" | "directory"): Promise<void>;
}
