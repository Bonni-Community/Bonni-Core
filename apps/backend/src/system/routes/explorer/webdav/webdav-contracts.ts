export type WebdavConfig = {
  name: string; server: string; mode: "auto" | "manual"; webdavUrl: string; folder: string; readOnly: boolean;
  credentials: { username: string; password: string };
};
export type WebdavEntry = { name: string; path: string; type: "file" | "directory"; size: number; modifiedAt: string | null; etag?: string };
export type WebdavProbeResult = { ok: true; checkedAt: string };
export type WebdavErrorCode =
  | "WEBDAV_CONFIG_INVALID" | "WEBDAV_PATH_INVALID" | "WEBDAV_CREDENTIAL_INVALID"
  | "WEBDAV_HOST_FORBIDDEN" | "WEBDAV_DNS_FAILED" | "WEBDAV_TLS_FAILED" | "WEBDAV_REDIRECT_REJECTED"
  | "WEBDAV_BUSY" | "WEBDAV_TIMEOUT" | "WEBDAV_AUTH_FAILED" | "WEBDAV_ACCESS_DENIED"
  | "WEBDAV_NOT_FOUND" | "WEBDAV_TARGET_EXISTS" | "WEBDAV_PRECONDITION_FAILED" | "WEBDAV_PRECONDITION_REQUIRED"
  | "WEBDAV_DIRECTORY_DELETE_UNSUPPORTED" | "WEBDAV_READ_ONLY" | "WEBDAV_FILE_TOO_LARGE"
  | "WEBDAV_OUTPUT_LIMIT" | "WEBDAV_XML_INVALID" | "WEBDAV_RESPONSE_INVALID" | "WEBDAV_HREF_FORBIDDEN"
  | "WEBDAV_NETWORK_FAILED" | "WEBDAV_OPERATION_FAILED";
export type WebdavHealth = { available: boolean; client: "webdav"; version: null; code?: WebdavErrorCode };

const MESSAGES: Record<WebdavErrorCode, string> = {
  WEBDAV_CONFIG_INVALID: "Die WebDAV-Verbindungsdaten sind ungültig.",
  WEBDAV_PATH_INVALID: "Der Pfad muss innerhalb des eingestellten WebDAV-Ordners liegen.",
  WEBDAV_CREDENTIAL_INVALID: "Die WebDAV-Zugangsdaten sind ungültig.",
  WEBDAV_HOST_FORBIDDEN: "Dieses WebDAV-Ziel ist durch die Serverrichtlinie gesperrt.",
  WEBDAV_DNS_FAILED: "Der WebDAV-Server konnte nicht aufgelöst werden.",
  WEBDAV_TLS_FAILED: "Das HTTPS-Zertifikat des WebDAV-Servers konnte nicht bestätigt werden.",
  WEBDAV_REDIRECT_REJECTED: "Der WebDAV-Server hat auf eine andere Adresse verwiesen. Bitte prüfe die WebDAV-Adresse.",
  WEBDAV_BUSY: "Die WebDAV-Verbindungen sind ausgelastet. Bitte versuche es erneut.",
  WEBDAV_TIMEOUT: "Der WebDAV-Server hat nicht rechtzeitig geantwortet.",
  WEBDAV_AUTH_FAILED: "Die Anmeldung am WebDAV-Server ist fehlgeschlagen. Prüfe Benutzername und Passwort oder App-Passwort.",
  WEBDAV_ACCESS_DENIED: "Der WebDAV-Server hat diese Aktion nicht erlaubt.",
  WEBDAV_NOT_FOUND: "Die Datei, der Ordner oder der WebDAV-Endpunkt wurde nicht gefunden.",
  WEBDAV_TARGET_EXISTS: "Am Ziel existiert bereits eine Datei oder ein Ordner mit diesem Namen.",
  WEBDAV_PRECONDITION_FAILED: "Die Datei wurde inzwischen geändert. Bitte lade die Ordneransicht erneut.",
  WEBDAV_PRECONDITION_REQUIRED: "Der WebDAV-Server liefert keine sichere Versionskennung für diese Aktion.",
  WEBDAV_DIRECTORY_DELETE_UNSUPPORTED: "WebDAV-Ordner können hier nicht gelöscht werden, da WebDAV dabei alle enthaltenen Dateien löschen würde.",
  WEBDAV_READ_ONLY: "Diese WebDAV-Verbindung ist schreibgeschützt.",
  WEBDAV_FILE_TOO_LARGE: "Die Datei überschreitet die zugelassene Größe.",
  WEBDAV_OUTPUT_LIMIT: "Die Antwort des WebDAV-Servers ist zu groß.",
  WEBDAV_XML_INVALID: "Die WebDAV-Antwort konnte nicht sicher gelesen werden.",
  WEBDAV_RESPONSE_INVALID: "Der WebDAV-Server hat eine unerwartete Antwort geliefert.",
  WEBDAV_HREF_FORBIDDEN: "Die WebDAV-Antwort enthält einen Pfad außerhalb der eingestellten Verbindung.",
  WEBDAV_NETWORK_FAILED: "Der WebDAV-Server ist nicht erreichbar.",
  WEBDAV_OPERATION_FAILED: "Die WebDAV-Aktion ist fehlgeschlagen.",
};
export class WebdavClientError extends Error {
  readonly statusCode: number;
  constructor(readonly code: WebdavErrorCode, readonly retryWithManual = false) {
    super(MESSAGES[code]); this.name = "WebdavClientError";
    this.statusCode = code === "WEBDAV_DIRECTORY_DELETE_UNSUPPORTED" ? 405
      : ["WEBDAV_TARGET_EXISTS", "WEBDAV_PRECONDITION_FAILED", "WEBDAV_PRECONDITION_REQUIRED"].includes(code) ? 409
        : ["WEBDAV_AUTH_FAILED", "WEBDAV_ACCESS_DENIED", "WEBDAV_HOST_FORBIDDEN", "WEBDAV_READ_ONLY"].includes(code) ? 403
          : code === "WEBDAV_NOT_FOUND" ? 404 : code === "WEBDAV_FILE_TOO_LARGE" || code === "WEBDAV_OUTPUT_LIMIT" ? 413
            : code === "WEBDAV_BUSY" ? 503 : code === "WEBDAV_TIMEOUT" ? 504
              : ["WEBDAV_CONFIG_INVALID", "WEBDAV_PATH_INVALID", "WEBDAV_CREDENTIAL_INVALID"].includes(code) ? 400 : 502;
  }
}
export interface WebdavTransport {
  health(): Promise<WebdavHealth>;
  probe(config: WebdavConfig): Promise<WebdavProbeResult>;
  list(config: WebdavConfig, path: string): Promise<WebdavEntry[]>;
  download(config: WebdavConfig, path: string): Promise<Buffer>;
  upload(config: WebdavConfig, path: string, bytes: Uint8Array): Promise<void>;
  mkdir(config: WebdavConfig, path: string): Promise<void>;
  rename(config: WebdavConfig, from: string, to: string): Promise<void>;
  remove(config: WebdavConfig, path: string, kind: "file" | "directory"): Promise<void>;
}
