import { apiContracts, contactsApiContracts, identitiesApiContracts, nfcApiContracts, presenceApiContracts, type NfcRegisterInput,
  type PresenceMarkInput, type PresenceSettingsInput, type PresenceBridgeCreateInput, type IdentityListQuery,
  type IdentityCreateInput, type IdentityIssueCodeInput, type IdentityIdentifyInput, type ContactListQuery, type ContactWriteInput,
  type ContactGroupInput, type ContactCsvRequest, type ContactTemplateUpdate, type ContactDeleteInput, type BarOpenTabsDeltaRequest } from '@bonni/core-contracts';
export * from '@bonni/core-contracts';

export function createBonniClient(baseUrl: string, fetcher: typeof fetch = fetch, getAccessToken?: () => string) {
  const base = new URL(baseUrl);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error('SDK_BASE_URL_INVALID');
  async function invoke<K extends keyof typeof apiContracts>(operation: K, input: unknown, signal?: AbortSignal) {
    const contract = apiContracts[operation];
    const body = 'body' in contract ? contract.body.parse(input) : undefined;
    const query = contract.query.parse('body' in contract ? {} : input);
    const url = new URL(contract.path, base);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    const token = contract.auth ? getAccessToken?.() : undefined;
    if (contract.auth && !token) throw new Error('SDK_AUTH_REQUIRED');
    const headers: Record<string, string> = { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...('body' in contract ? { 'Content-Type': 'application/json' } : {}) };
    const response = await fetcher(url, { method: contract.method, ...(Object.keys(headers).length ? { headers } : {}),
      ...('body' in contract ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}) });
    const documentedStatuses: readonly number[] = 'responseStatuses' in contract ? contract.responseStatuses : [];
    if (!response.ok && !documentedStatuses.includes(response.status)) throw Object.assign(new Error('SDK_HTTP_ERROR'), { status: response.status });
    return contract.response.parse(await response.json());
  }
  async function invokeContacts<K extends keyof typeof contactsApiContracts>(operation: K,
    input: { params?: unknown; query?: unknown; body?: unknown }, signal?: AbortSignal) {
    const contract = contactsApiContracts[operation];
    const params = 'params' in contract ? contract.params.parse(input.params) : {};
    const body = 'body' in contract ? contract.body.parse(input.body) : undefined;
    const query = contract.query.parse(input.query ?? {});
    const path = contract.path.replace(/\{([^}]+)\}/g, (_match, key: string) => encodeURIComponent(params[key as keyof typeof params]));
    const url = new URL(path, base);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    const token = getAccessToken?.();
    if (!token) throw new Error('SDK_AUTH_REQUIRED');
    const response = await fetcher(url, { method: contract.method,
      headers: { Authorization: `Bearer ${token}`, ...('body' in contract ? { 'Content-Type': 'application/json' } : {}) },
      ...('body' in contract ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}) });
    if (!response.ok) throw Object.assign(new Error('SDK_HTTP_ERROR'), { status: response.status });
    return contract.response.parse(await response.json());
  }
  async function invokeIdentities<K extends keyof typeof identitiesApiContracts>(operation: K,
    input: { params?: unknown; query?: unknown; body?: unknown; headers?: unknown }, signal?: AbortSignal) {
    const contract = identitiesApiContracts[operation];
    const params = 'params' in contract ? contract.params.parse(input.params) : {};
    const body = 'body' in contract ? contract.body.parse(input.body) : undefined;
    const query = contract.query.parse(input.query ?? {});
    const extraHeaders = 'headers' in contract ? contract.headers.parse(input.headers) : {};
    const path = contract.path.replace(/\{([^}]+)\}/g, (_match, key: string) => encodeURIComponent(params[key as keyof typeof params]));
    const url = new URL(path, base);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, String(value));
    const token = getAccessToken?.();
    if (!token) throw new Error('SDK_AUTH_REQUIRED');
    const response = await fetcher(url, { method: contract.method,
      headers: { Authorization: `Bearer ${token}`, ...extraHeaders, ...('body' in contract ? { 'Content-Type': 'application/json' } : {}) },
      ...('body' in contract ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}) });
    if (!response.ok) throw Object.assign(new Error('SDK_HTTP_ERROR'), { status: response.status });
    return contract.response.parse(await response.json());
  }

  const accessContracts = { ...nfcApiContracts, ...presenceApiContracts };
  async function invokeAccess<K extends keyof typeof accessContracts>(operation: K,
    input: { params?: unknown; body?: unknown }, signal?: AbortSignal, bridgeToken?: string) {
    const contract = accessContracts[operation];
    const params = 'params' in contract ? contract.params.parse(input.params) : {};
    const body = 'body' in contract ? contract.body.parse(input.body) : undefined;
    const values: Record<string, string> = params;
    // WHATWG URLs normalize dot segments even when percent-encoded. Opaque
    // references remain supported without allowing a different endpoint.
    if (Object.values(values).some(value => value === '.' || value === '..')) throw new Error('SDK_PATH_PARAMETER_INVALID');
    const path = contract.path.replace(/\{([^}]+)\}/g, (_match, key: string) => encodeURIComponent(values[key]!));
    const token = operation === 'presenceBridgeRead' || operation === 'presenceBridgeMemberRead' ? bridgeToken : getAccessToken?.();
    if (!token) throw new Error('SDK_AUTH_REQUIRED');
    const response = await fetcher(new URL(path, base), { method: contract.method,
      headers: { Authorization: `Bearer ${token}`, ...('body' in contract ? { 'Content-Type': 'application/json' } : {}) },
      ...('body' in contract ? { body: JSON.stringify(body) } : {}), ...(signal ? { signal } : {}) });
    if (!response.ok) throw Object.assign(new Error('SDK_HTTP_ERROR'), { status: response.status });
    return contract.response.parse(await response.json());
  }

  return {
    nfc: {
      list: async (memberId: string, signal?: AbortSignal) => nfcApiContracts.nfcList.response.parse(await invokeAccess('nfcList', { params: { memberId } }, signal)),
      register: async (memberId: string, body: NfcRegisterInput, signal?: AbortSignal) => nfcApiContracts.nfcRegister.response.parse(await invokeAccess('nfcRegister', { params: { memberId }, body }, signal)),
      revoke: async (memberId: string, tagId: string, signal?: AbortSignal) => nfcApiContracts.nfcRevoke.response.parse(await invokeAccess('nfcRevoke', { params: { memberId, tagId } }, signal)),
    },
    presence: {
      overview: async (signal?: AbortSignal) => presenceApiContracts.presenceOverview.response.parse(await invokeAccess('presenceOverview', {}, signal)),
      mark: async (body: PresenceMarkInput, signal?: AbortSignal) => presenceApiContracts.presenceMark.response.parse(await invokeAccess('presenceMark', { body }, signal)),
      settings: async (body: PresenceSettingsInput, signal?: AbortSignal) => presenceApiContracts.presenceSettings.response.parse(await invokeAccess('presenceSettings', { body }, signal)),
      bridges: async (signal?: AbortSignal) => presenceApiContracts.presenceBridges.response.parse(await invokeAccess('presenceBridges', {}, signal)),
      createBridge: async (body: PresenceBridgeCreateInput, signal?: AbortSignal) => presenceApiContracts.presenceBridgeCreate.response.parse(await invokeAccess('presenceBridgeCreate', { body }, signal)),
      revokeBridge: async (id: string, signal?: AbortSignal) => presenceApiContracts.presenceBridgeRevoke.response.parse(await invokeAccess('presenceBridgeRevoke', { params: { id } }, signal)),
    },
    presenceBridge: {
      read: async (token: string, signal?: AbortSignal) => presenceApiContracts.presenceBridgeRead.response.parse(await invokeAccess('presenceBridgeRead', {}, signal, token)),
      member: async (memberId: string, token: string, signal?: AbortSignal) => presenceApiContracts.presenceBridgeMemberRead.response.parse(await invokeAccess('presenceBridgeMemberRead', { params: { memberId } }, signal, token)),
    },
    identities: {
      list: async (query: IdentityListQuery = {}, signal?: AbortSignal) => identitiesApiContracts.identitiesList.response.parse(await invokeIdentities('identitiesList', { query }, signal)),
      create: async (body: IdentityCreateInput, operationId: string, signal?: AbortSignal) => identitiesApiContracts.identitiesCreate.response.parse(await invokeIdentities('identitiesCreate', { body, headers: { 'Idempotency-Key': operationId } }, signal)),
      identify: async (body: IdentityIdentifyInput, signal?: AbortSignal) => identitiesApiContracts.identitiesIdentify.response.parse(await invokeIdentities('identitiesIdentify', { body }, signal)),
      read: async (identityId: string, signal?: AbortSignal) => identitiesApiContracts.identitiesRead.response.parse(await invokeIdentities('identitiesRead', { params: { identityId } }, signal)),
      codes: async (identityId: string, signal?: AbortSignal) => identitiesApiContracts.identitiesCodes.response.parse(await invokeIdentities('identitiesCodes', { params: { identityId } }, signal)),
      issueCode: async (identityId: string, body: IdentityIssueCodeInput, signal?: AbortSignal) => identitiesApiContracts.identitiesIssueCode.response.parse(await invokeIdentities('identitiesIssueCode', { params: { identityId }, body }, signal)),
      displayCode: async (identityId: string, codeId: string, signal?: AbortSignal) => identitiesApiContracts.identitiesDisplayCode.response.parse(await invokeIdentities('identitiesDisplayCode', { params: { identityId, codeId }, body: {} }, signal)),
      revokeCode: async (identityId: string, codeId: string, signal?: AbortSignal) => identitiesApiContracts.identitiesRevokeCode.response.parse(await invokeIdentities('identitiesRevokeCode', { params: { identityId, codeId }, body: {} }, signal)),
    },
    contacts: {
      list: async (query: ContactListQuery = {}, signal?: AbortSignal) => contactsApiContracts.contactsList.response.parse(await invokeContacts('contactsList', { query }, signal)),
      groups: async (signal?: AbortSignal) => contactsApiContracts.contactsGroups.response.parse(await invokeContacts('contactsGroups', {}, signal)),
      createGroup: async (body: ContactGroupInput, signal?: AbortSignal) => contactsApiContracts.contactsCreateGroup.response.parse(await invokeContacts('contactsCreateGroup', { body }, signal)),
      updateTemplate: async (id: string, body: ContactTemplateUpdate, signal?: AbortSignal) => contactsApiContracts.contactsUpdateTemplate.response.parse(await invokeContacts('contactsUpdateTemplate', { params: { id }, body }, signal)),
      read: async (id: string, signal?: AbortSignal) => contactsApiContracts.contactsRead.response.parse(await invokeContacts('contactsRead', { params: { id } }, signal)),
      create: async (body: ContactWriteInput, signal?: AbortSignal) => contactsApiContracts.contactsCreate.response.parse(await invokeContacts('contactsCreate', { body }, signal)),
      update: async (id: string, body: ContactWriteInput, signal?: AbortSignal) => contactsApiContracts.contactsUpdate.response.parse(await invokeContacts('contactsUpdate', { params: { id }, body }, signal)),
      deletionInfo: async (id: string, signal?: AbortSignal) => contactsApiContracts.contactsDeletionInfo.response.parse(await invokeContacts('contactsDeletionInfo', { params: { id } }, signal)),
      remove: async (id: string, body: ContactDeleteInput, signal?: AbortSignal) => contactsApiContracts.contactsDelete.response.parse(await invokeContacts('contactsDelete', { params: { id }, body }, signal)),
      importPeople: async (body: { cursor?: string } = {}, signal?: AbortSignal) => contactsApiContracts.contactsImportPeople.response.parse(await invokeContacts('contactsImportPeople', { body }, signal)),
      previewCsv: async (body: ContactCsvRequest, signal?: AbortSignal) => contactsApiContracts.contactsPreviewCsv.response.parse(await invokeContacts('contactsPreviewCsv', { body }, signal)),
      importCsv: async (body: ContactCsvRequest, signal?: AbortSignal) => contactsApiContracts.contactsImportCsv.response.parse(await invokeContacts('contactsImportCsv', { body }, signal)),
    },
    healthLive: async (signal?: AbortSignal) => apiContracts.healthLive.response.parse(await invoke('healthLive', {}, signal)),
    healthReady: async (signal?: AbortSignal) => apiContracts.healthReady.response.parse(await invoke('healthReady', {}, signal)),
    healthLocalUpdateReady: async (signal?: AbortSignal) => apiContracts.healthLocalUpdateReady.response.parse(await invoke('healthLocalUpdateReady', {}, signal)),
    healthUpdateProbe: async (signal?: AbortSignal) => apiContracts.healthUpdateProbe.response.parse(await invoke('healthUpdateProbe', {}, signal)),
    runtimeLive: async (signal?: AbortSignal) => apiContracts.runtimeLive.response.parse(await invoke('runtimeLive', {}, signal)),
    runtimeSlot: async (signal?: AbortSignal) => apiContracts.runtimeSlot.response.parse(await invoke('runtimeSlot', {}, signal)),
    runtimeReady: async (signal?: AbortSignal) => apiContracts.runtimeReady.response.parse(await invoke('runtimeReady', {}, signal)),
    runtimeFallback: async (signal?: AbortSignal) => apiContracts.runtimeFallback.response.parse(await invoke('runtimeFallback', {}, signal)),
    systemRuntimeLive: async (signal?: AbortSignal) => apiContracts.systemRuntimeLive.response.parse(await invoke('systemRuntimeLive', {}, signal)),
    systemRuntimeReady: async (signal?: AbortSignal) => apiContracts.systemRuntimeReady.response.parse(await invoke('systemRuntimeReady', {}, signal)),
    issueBarTicket: async (signal?: AbortSignal) => apiContracts.barTicket.response.parse(await invoke('barTicket', {}, signal)),
    issueBarTicketV2: async (signal?: AbortSignal) => apiContracts.barTicketV2.response.parse(await invoke('barTicketV2', {}, signal)),
    barOpenTabsSnapshot: async (signal?: AbortSignal) => apiContracts.barOpenTabsSnapshot.response.parse(await invoke('barOpenTabsSnapshot', {}, signal)),
    barOpenTabsDelta: async (query: BarOpenTabsDeltaRequest, signal?: AbortSignal) => apiContracts.barOpenTabsDelta.response.parse(await invoke('barOpenTabsDelta', query, signal)),
    reportClientLog: async (input: unknown = {}, signal?: AbortSignal) => apiContracts.clientLog.response.parse(await invoke('clientLog', input ?? {}, signal)),
    reportOperationDiagnostic: async (input: unknown, signal?: AbortSignal) => apiContracts.operationDiagnostic.response.parse(await invoke('operationDiagnostic', input, signal)),
    coreInfo: async (signal?: AbortSignal) => apiContracts.coreInfo.response.parse(await invoke('coreInfo', {}, signal)),
    capabilities: async (query: { state?: 'native' | 'pending' } = {}, signal?: AbortSignal) =>
      apiContracts.capabilities.response.parse(await invoke('capabilities', query, signal)),
  };
}

// Server-side module consumers wrap only the capabilities injected by Core.
export { createHubPortClient } from '@bonni/hub-contracts';
