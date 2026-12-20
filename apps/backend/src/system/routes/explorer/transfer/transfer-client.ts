import { normalizeTransferConfig } from "./transfer-common.js";
import type { TransferConfig, TransferTransport } from "./transfer-contracts.js";
import { ftpClientTransport } from "./ftp-client.js";
import { sftpClientTransport } from "./sftp-client.js";

export function createTransferClientTransport(options: { ftp?: TransferTransport; sftp?: TransferTransport } = {}): TransferTransport {
  const selected = (config: TransferConfig) => config.protocol === "sftp" ? options.sftp ?? sftpClientTransport : options.ftp ?? ftpClientTransport;
  return {
    async health() { return { available: true, client: "ftp-ftps-sftp", version: null }; },
    probe(raw) { const config = normalizeTransferConfig(raw); return selected(config).probe(config); },
    list(raw, path) { const config = normalizeTransferConfig(raw); return selected(config).list(config, path); },
    download(raw, path) { const config = normalizeTransferConfig(raw); return selected(config).download(config, path); },
    upload(raw, path, bytes) { const config = normalizeTransferConfig(raw); return selected(config).upload(config, path, bytes); },
    mkdir(raw, path) { const config = normalizeTransferConfig(raw); return selected(config).mkdir(config, path); },
    rename(raw, from, to) { const config = normalizeTransferConfig(raw); return selected(config).rename(config, from, to); },
    remove(raw, path, kind) { const config = normalizeTransferConfig(raw); return selected(config).remove(config, path, kind); },
  };
}
export const transferClientTransport = createTransferClientTransport();
