export type NextcloudConfig = {
  name: string;
  server: string;
  mode: "auto" | "manual";
  webdavUrl: string;
  folder: string;
  readOnly: boolean;
  credentials: { username: string; password: string };
};
export type NextcloudEntry = { name: string; path: string; type: "file" | "directory"; size: number; modifiedAt: string | null; etag?: string };
export type NextcloudProbeResult = { ok: true; checkedAt: string };
export type NextcloudErrorCode =
  | "NEXTCLOUD_CONFIG_INVALID" | "NEXTCLOUD_PATH_INVALID" | "NEXTCLOUD_CREDENTIAL_INVALID"
  | "NEXTCLOUD_HOST_FORBIDDEN" | "NEXTCLOUD_DNS_FAILED" | "NEXTCLOUD_TLS_FAILED" | "NEXTCLOUD_REDIRECT_REJECTED"
  | "NEXTCLOUD_BUSY" | "NEXTCLOUD_TIMEOUT" | "NEXTCLOUD_AUTH_FAILED" | "NEXTCLOUD_ACCESS_DENIED"
  | "NEXTCLOUD_NOT_FOUND" | "NEXTCLOUD_TARGET_EXISTS" | "NEXTCLOUD_PRECONDITION_FAILED" | "NEXTCLOUD_PRECONDITION_REQUIRED"
  | "NEXTCLOUD_DIRECTORY_DELETE_UNSUPPORTED" | "NEXTCLOUD_READ_ONLY" | "NEXTCLOUD_FILE_TOO_LARGE"
  | "NEXTCLOUD_OUTPUT_LIMIT" | "NEXTCLOUD_XML_INVALID" | "NEXTCLOUD_RESPONSE_INVALID" | "NEXTCLOUD_HREF_FORBIDDEN"
  | "NEXTCLOUD_NETWORK_FAILED" | "NEXTCLOUD_OPERATION_FAILED";
export type NextcloudHealth = { available: boolean; client: "nextcloud-webdav"; version: null; code?: NextcloudErrorCode };

const MESSAGES: Record<NextcloudErrorCode, string> = {
  NEXTCLOUD_CONFIG_INVALID: "Die Nextcloud-Verbindungsdaten sind ungültig.",
  NEXTCLOUD_PATH_INVALID: "Der Pfad muss innerhalb des eingestellten Nextcloud-Ordners liegen.",
  NEXTCLOUD_CREDENTIAL_INVALID: "Die Nextcloud-Zugangsdaten sind ungültig.",
  NEXTCLOUD_HOST_FORBIDDEN: "Dieses Nextcloud-Ziel ist durch die Serverrichtlinie gesperrt.",
  NEXTCLOUD_DNS_FAILED: "Der Nextcloud-Server konnte nicht aufgelöst werden.",
  NEXTCLOUD_TLS_FAILED: "Das HTTPS-Zertifikat der Nextcloud konnte nicht bestätigt werden.",
  NEXTCLOUD_REDIRECT_REJECTED: "Die Nextcloud hat auf eine andere Adresse verwiesen. Bitte prüfe die WebDAV-Adresse.",
  NEXTCLOUD_BUSY: "Die Nextcloud-Verbindungen sind ausgelastet. Bitte versuche es erneut.",
  NEXTCLOUD_TIMEOUT: "Die Nextcloud hat nicht rechtzeitig geantwortet.",
  NEXTCLOUD_AUTH_FAILED: "Die Anmeldung bei Nextcloud ist fehlgeschlagen. Prüfe Benutzername und App-Passwort.",
  NEXTCLOUD_ACCESS_DENIED: "Die Nextcloud hat diese Aktion nicht erlaubt.",
  NEXTCLOUD_NOT_FOUND: "Die Datei, der Ordner oder der WebDAV-Endpunkt wurde nicht gefunden.",
  NEXTCLOUD_TARGET_EXISTS: "Am Ziel existiert bereits eine Datei oder ein Ordner mit diesem Namen.",
  NEXTCLOUD_PRECONDITION_FAILED: "Die Datei wurde inzwischen geändert. Bitte lade die Ordneransicht erneut.",
  NEXTCLOUD_PRECONDITION_REQUIRED: "Die Nextcloud liefert keine sichere Versionskennung für diese Aktion.",
  NEXTCLOUD_DIRECTORY_DELETE_UNSUPPORTED: "Nextcloud-Ordner können hier nicht gelöscht werden, da Nextcloud dabei alle enthaltenen Dateien löschen würde.",
  NEXTCLOUD_READ_ONLY: "Diese Nextcloud-Verbindung ist schreibgeschützt.",
  NEXTCLOUD_FILE_TOO_LARGE: "Die Datei überschreitet die zugelassene Größe.",
  NEXTCLOUD_OUTPUT_LIMIT: "Die Antwort der Nextcloud ist zu groß.",
  NEXTCLOUD_XML_INVALID: "Die WebDAV-Antwort konnte nicht sicher gelesen werden.",
  NEXTCLOUD_RESPONSE_INVALID: "Die Nextcloud hat eine unerwartete WebDAV-Antwort geliefert.",
  NEXTCLOUD_HREF_FORBIDDEN: "Die Nextcloud-Antwort enthält einen Pfad außerhalb der eingestellten Verbindung.",
  NEXTCLOUD_NETWORK_FAILED: "Die Nextcloud ist nicht erreichbar.",
  NEXTCLOUD_OPERATION_FAILED: "Die Nextcloud-Aktion ist fehlgeschlagen.",
};

export class NextcloudClientError extends Error {
  readonly statusCode: number;
  readonly retryWithManual: boolean;
  constructor(readonly code: NextcloudErrorCode, retryWithManual = false) {
    super(MESSAGES[code]); this.name = "NextcloudClientError"; this.retryWithManual = retryWithManual;
    this.statusCode = code === "NEXTCLOUD_DIRECTORY_DELETE_UNSUPPORTED" ? 405
      : ["NEXTCLOUD_TARGET_EXISTS", "NEXTCLOUD_PRECONDITION_FAILED", "NEXTCLOUD_PRECONDITION_REQUIRED"].includes(code) ? 409
        : ["NEXTCLOUD_AUTH_FAILED", "NEXTCLOUD_ACCESS_DENIED", "NEXTCLOUD_HOST_FORBIDDEN", "NEXTCLOUD_READ_ONLY"].includes(code) ? 403
          : code === "NEXTCLOUD_NOT_FOUND" ? 404
            : code === "NEXTCLOUD_FILE_TOO_LARGE" || code === "NEXTCLOUD_OUTPUT_LIMIT" ? 413
              : code === "NEXTCLOUD_BUSY" ? 503 : code === "NEXTCLOUD_TIMEOUT" ? 504
                : ["NEXTCLOUD_CONFIG_INVALID", "NEXTCLOUD_PATH_INVALID", "NEXTCLOUD_CREDENTIAL_INVALID"].includes(code) ? 400 : 502;
  }
}

export interface NextcloudTransport {
  health(): Promise<NextcloudHealth>;
  probe(config: NextcloudConfig): Promise<NextcloudProbeResult>;
  list(config: NextcloudConfig, path: string): Promise<NextcloudEntry[]>;
  download(config: NextcloudConfig, path: string): Promise<Buffer>;
  upload(config: NextcloudConfig, path: string, bytes: Uint8Array): Promise<void>;
  mkdir(config: NextcloudConfig, path: string): Promise<void>;
  rename(config: NextcloudConfig, from: string, to: string): Promise<void>;
  remove(config: NextcloudConfig, path: string, kind: "file" | "directory"): Promise<void>;
}
