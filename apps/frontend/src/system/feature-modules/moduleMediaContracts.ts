export type MediaRpcContract = Readonly<{
  schemaVersion: 'bonni.module-rpc/v1'; moduleId: string; basePath: string; routes: readonly unknown[];
  maxBodyBytes?: number;
}>;
export const isMediaRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** The shared RPC validator checks each route before sending. This guard
 * gives the typed media queue an explicit boundary for its raw host contract.
 */
export function mediaRpcContract(value: unknown, moduleId: string): MediaRpcContract {
  if (!isMediaRecord(value) || value.schemaVersion !== 'bonni.module-rpc/v1' || value.moduleId !== moduleId
    || typeof value.basePath !== 'string' || !Array.isArray(value.routes)
    || (value.maxBodyBytes !== undefined && (typeof value.maxBodyBytes !== 'number' || !Number.isFinite(value.maxBodyBytes)))) {
    throw new Error('Der Fotovertrag ist nicht verfügbar.');
  }
  return value as MediaRpcContract;
}

export function assertMediaReceipt(value: unknown, expected: { id: string; sha256: string; bytes: number }): void {
  if (!isMediaRecord(value) || value.schema !== 'bonni.media-receipt/v1' || value.uploadId !== expected.id
    || value.sha256 !== expected.sha256 || value.bytes !== expected.bytes) {
    throw new Error('Die sichere Speicherbestätigung für das Foto fehlt.');
  }
}

export function assertMediaRpcResult(value: unknown, expected: { id: string; sha256: string; bytes: number }): void {
  if (!isMediaRecord(value) || value.ok !== true) {
    const payload = isMediaRecord(value) && isMediaRecord(value.payload) ? value.payload : null;
    throw new Error(typeof payload?.message === 'string' && payload.message ? payload.message : 'Foto noch nicht übertragen.');
  }
  assertMediaReceipt(value.payload, expected);
}
