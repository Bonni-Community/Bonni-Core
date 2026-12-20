import { CORE_X_TESTED_VERSION, REQUIRED_CORE_CAPABILITIES } from './stueberl-dev2-contracts.js';
import type { CoreCompatibility } from './stueberl-dev2-contracts.js';

export type CoreTransport = (url: string, init: RequestInit) => Promise<Response>;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
type CoreMetadata = Readonly<{
  product: 'Bonni Core'; branch: 'x'; language: 'TypeScript'; framework: 'NestJS';
  httpAdapter: 'Fastify'; version: string; stage: string; featureParity: boolean;
}>;
type CoreCapability = Readonly<{ id: string; label: string; state: 'native' | 'pending' }>;
function isMetadata(value: Record<string, unknown>): value is CoreMetadata {
  return value.product === 'Bonni Core' && value.branch === 'x' && value.language === 'TypeScript'
    && value.framework === 'NestJS' && value.httpAdapter === 'Fastify'
    && typeof value.version === 'string' && value.version.length <= 100 && /^\d+\.\d+\.\d+-x-DEV\d+$/.test(value.version)
    && typeof value.stage === 'string' && /^[a-z][a-z-]{0,63}$/.test(value.stage) && typeof value.featureParity === 'boolean'
    && (value.version !== CORE_X_TESTED_VERSION || (value.stage === 'foundation' && value.featureParity === false));
}
function isCapability(value: unknown): value is CoreCapability {
  return isRecord(value) && typeof value.id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value.id)
    && typeof value.label === 'string' && value.label.trim().length > 0 && value.label.length <= 200
    && (value.state === 'native' || value.state === 'pending');
}
async function boundedJson(response: Response): Promise<unknown> {
  const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (!response.ok || mediaType !== 'application/json') throw new Error('CORE_RESPONSE_INVALID');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('CORE_RESPONSE_INVALID');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 64 * 1024) throw new Error('CORE_RESPONSE_INVALID');
      chunks.push(value);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

/** Read-only handshake with the actual DEV22 metadata API. No legacy fallback. */
export class CoreXClient {
  constructor(private readonly baseUrl: string, private readonly transport: CoreTransport = fetch) {}
  async inspect(): Promise<CoreCompatibility> {
    const result = { reachable: false, protocolCompatible: false, versionTested: false, operationalReady: false as const, missingCapabilities: [...REQUIRED_CORE_CAPABILITIES] };
    try {
      const init: RequestInit = { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(2500), headers: { accept: 'application/json' } };
      const response = await this.transport(`${this.baseUrl}/api/core`, init);
      result.reachable = true;
      const info = await boundedJson(response);
      if (!isRecord(info) || typeof info.product !== 'string' || typeof info.branch !== 'string') return { ...result, code: 'CORE_RESPONSE_INVALID' };
      if (info.product !== 'Bonni Core' || info.branch !== 'x' || info.framework !== 'NestJS' || info.httpAdapter !== 'Fastify') return { ...result, code: 'CORE_LINE_UNSUPPORTED' };
      if (!isMetadata(info)) return { ...result, code: 'CORE_RESPONSE_INVALID' };
      const capabilities = await boundedJson(await this.transport(`${this.baseUrl}/api/core/capabilities`, init));
      if (!isRecord(capabilities) || !Array.isArray(capabilities.items) || capabilities.items.length > 100
        || !capabilities.items.every(isCapability)) {
        return { ...result, code: 'CORE_RESPONSE_INVALID' };
      }
      const ids = capabilities.items.map(item => item.id);
      if (new Set(ids).size !== ids.length) return { ...result, code: 'CORE_RESPONSE_INVALID' };
      const native = new Set(capabilities.items.filter(item => item.state === 'native').map(item => item.id));
      const missingCapabilities = REQUIRED_CORE_CAPABILITIES.filter(id => !native.has(id));
      const versionTested = info.version === CORE_X_TESTED_VERSION;
      return { reachable: true, protocolCompatible: true, versionTested, operationalReady: false, coreVersion: info.version, missingCapabilities,
        code: !versionTested ? 'CORE_VERSION_UNTESTED' : missingCapabilities.length ? 'CORE_CAPABILITIES_PENDING' : 'APP_MIGRATION_INCOMPLETE' };
    } catch (error) {
      return { ...result, code: result.reachable && error instanceof Error && (error.message === 'CORE_RESPONSE_INVALID' || error instanceof SyntaxError) ? 'CORE_RESPONSE_INVALID' : 'CORE_UNREACHABLE' };
    }
  }
}
