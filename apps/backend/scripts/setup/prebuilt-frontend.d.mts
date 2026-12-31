export interface PrebuiltFrontendMarker {
  schemaVersion: 'bonni.prebuilt-frontend/v1';
  coreVersion: string;
  files: Array<{ path: string; bytes: number; sha256: string }>;
  treeSha256: string;
}
export const CORE_VERSION: string;
export function createPrebuiltFrontendMarker(root: string): Promise<PrebuiltFrontendMarker>;
export function verifyPrebuiltFrontend(root: string): Promise<PrebuiltFrontendMarker>;
