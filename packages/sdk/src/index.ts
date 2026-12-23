import { apiContracts } from '@bonni/core-contracts';
export * from '@bonni/core-contracts';

export function createBonniClient(baseUrl: string, fetcher: typeof fetch = fetch, getAccessToken?: () => string) {
  const base = new URL(baseUrl);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error('SDK_BASE_URL_INVALID');
  async function invoke<K extends keyof typeof apiContracts>(operation: K, input: unknown, signal?: AbortSignal) {
    const contract = apiContracts[operation];
    const query = contract.query.parse(input);
    const url = new URL(contract.path, base);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    const token = contract.auth ? getAccessToken?.() : undefined;
    if (contract.auth && !token) throw new Error('SDK_AUTH_REQUIRED');
    const response = await fetcher(url, { method: contract.method, ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}), ...(signal ? { signal } : {}) });
    if (!response.ok) throw Object.assign(new Error('SDK_HTTP_ERROR'), { status: response.status });
    return contract.response.parse(await response.json());
  }
  return {
    healthLive: async (signal?: AbortSignal) => apiContracts.healthLive.response.parse(await invoke('healthLive', {}, signal)),
    issueBarTicket: async (signal?: AbortSignal) => apiContracts.barTicket.response.parse(await invoke('barTicket', {}, signal)),
    coreInfo: async (signal?: AbortSignal) => apiContracts.coreInfo.response.parse(await invoke('coreInfo', {}, signal)),
    capabilities: async (query: { state?: 'native' | 'pending' } = {}, signal?: AbortSignal) =>
      apiContracts.capabilities.response.parse(await invoke('capabilities', query, signal)),
  };
}
