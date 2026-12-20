import type { CloudConfig, CloudProvider, CloudProviderTransport, CloudTokens, CloudTransport } from "./cloud-contracts.js";
import { CloudClientError } from "./cloud-contracts.js";
import { normalizeCloudConfig } from "./cloud-paths.js";
import { runCloudOperation } from "./cloud-http.js";
import { oneDriveClientTransport } from "./providers/onedrive-client.js";
import { createGoogleClientTransport } from "./providers/google-client.js";
import { dropboxClientTransport } from "./providers/dropbox-client.js";
import { boxClientTransport } from "./providers/box-client.js";
export { normalizeCloudConfig, normalizeCloudPath } from "./cloud-paths.js";
export function createCloudClientTransport(overrides: Partial<Record<CloudProvider, CloudProviderTransport>> = {}): CloudTransport {
 const adapters: Record<CloudProvider, CloudProviderTransport> = { onedrive: oneDriveClientTransport, google: createGoogleClientTransport(), dropbox: dropboxClientTransport, box: boxClientTransport, ...overrides };
 function operation<T>(raw: CloudConfig, tokens: CloudTokens, write: boolean, work: (adapter: CloudProviderTransport, config: CloudConfig) => Promise<T>): Promise<T> {
  const config = normalizeCloudConfig(raw);
  if (!tokens || tokens.tokenType !== "Bearer" || typeof tokens.accessToken !== "string" || !tokens.accessToken || /[\r\n\u0000]/u.test(tokens.accessToken)) throw new CloudClientError("CLOUD_AUTH_FAILED");
  if (write && config.readOnly) throw new CloudClientError("CLOUD_READ_ONLY");
  return runCloudOperation(() => work(adapters[config.provider], config));
 }
 return {
  probe(config, tokens) { return operation(config, tokens, false, (adapter, value) => adapter.probe(value, tokens)); },
  list(config, tokens, path) { return operation(config, tokens, false, (adapter, value) => adapter.list(value, tokens, path)); },
  download(config, tokens, path) { return operation(config, tokens, false, (adapter, value) => adapter.download(value, tokens, path)); },
  upload(config, tokens, path, bytes) { return operation(config, tokens, true, (adapter, value) => adapter.upload(value, tokens, path, bytes)); },
  mkdir(config, tokens, path) { return operation(config, tokens, true, (adapter, value) => adapter.mkdir(value, tokens, path)); },
  rename(config, tokens, from, to) { return operation(config, tokens, true, (adapter, value) => adapter.rename(value, tokens, from, to)); },
  remove(config, tokens, path, kind) { if (kind === "directory") throw new CloudClientError("CLOUD_DIRECTORY_DELETE_UNSUPPORTED"); return operation(config, tokens, true, (adapter, value) => adapter.remove(value, tokens, path, kind)); },
 };
}
export const cloudClientTransport = createCloudClientTransport();
