import { createNextcloudClientTransport, normalizeNextcloudConfig, normalizeNextcloudPath, type NextcloudClientOptions } from "../nextcloud/nextcloud-client.js";
import { NextcloudClientError, type NextcloudErrorCode } from "../nextcloud/nextcloud-contracts.js";
import { WebdavClientError, type WebdavConfig, type WebdavErrorCode, type WebdavTransport } from "./webdav-contracts.js";

export { WebdavClientError } from "./webdav-contracts.js";
export type { WebdavConfig, WebdavEntry, WebdavTransport } from "./webdav-contracts.js";
export type WebdavClientOptions = NextcloudClientOptions;

function webdavCode(code: NextcloudErrorCode): WebdavErrorCode {
  return code.replace(/^NEXTCLOUD_/u, "WEBDAV_") as WebdavErrorCode;
}
function sanitized(error: unknown): WebdavClientError {
  if (error instanceof WebdavClientError) return error;
  if (error instanceof NextcloudClientError) return new WebdavClientError(webdavCode(error.code), error.retryWithManual);
  return new WebdavClientError("WEBDAV_OPERATION_FAILED");
}

/** Generic DAV starts at the supplied collection, never a provider-specific URL. */
export function normalizeWebdavConfig(input: unknown): WebdavConfig {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new WebdavClientError("WEBDAV_CONFIG_INVALID");
    const source = input as Record<string, unknown>;
    const webdavUrl = source.webdavUrl === undefined || source.webdavUrl === "" ? source.server : source.webdavUrl;
    return normalizeNextcloudConfig({ ...source, webdavUrl });
  } catch (error) { throw sanitized(error); }
}
export function normalizeWebdavPath(input: unknown, options: { allowEmpty?: boolean } = {}): string {
  try { return normalizeNextcloudPath(input, options); } catch (error) { throw sanitized(error); }
}

/** Reuse the established pinned HTTPS/DAV engine and its bounded SAX parser. */
export function createWebdavClientTransport(options: WebdavClientOptions = {}): WebdavTransport {
  let engine: ReturnType<typeof createNextcloudClientTransport>;
  try { engine = createNextcloudClientTransport(options); } catch (error) { throw sanitized(error); }
  async function invoke<T>(config: WebdavConfig, work: (normalized: WebdavConfig) => Promise<T>): Promise<T> {
    try { return await work(normalizeWebdavConfig(config)); } catch (error) { throw sanitized(error); }
  }
  return {
    async health() {
      try { const health = await engine.health(); return { available: health.available, client: "webdav", version: null, ...(health.code ? { code: webdavCode(health.code) } : {}) }; }
      catch (error) { throw sanitized(error); }
    },
    probe(config) { return invoke(config, normalized => engine.probe(normalized)); },
    list(config, path) { return invoke(config, normalized => engine.list(normalized, path)); },
    download(config, path) { return invoke(config, normalized => engine.download(normalized, path)); },
    upload(config, path, bytes) { return invoke(config, normalized => engine.upload(normalized, path, bytes)); },
    mkdir(config, path) { return invoke(config, normalized => engine.mkdir(normalized, path)); },
    rename(config, from, to) { return invoke(config, normalized => engine.rename(normalized, from, to)); },
    remove(config, path, kind) { return invoke(config, normalized => engine.remove(normalized, path, kind)); },
  };
}
export const webdavClientTransport = createWebdavClientTransport();
export default webdavClientTransport;
