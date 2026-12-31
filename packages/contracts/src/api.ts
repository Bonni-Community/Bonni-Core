import { createHubOpenApiDocument } from '@bonni/hub-contracts';
import { z } from 'zod';
import { runtimeLiveSchema, runtimeReadySchema, runtimeLocalUpdateReadySchema, runtimeUpdateProbeSchema,
  runtimeSlotResponseSchema, runtimeFallbackSchema } from './runtime-status.js';
export * from './runtime-status.js';
import { clientLogInputSchema, clientDiagnosticAcceptedSchema, operationDiagnosticInputSchema, operationDiagnosticErrorSchema } from './client-diagnostics.js';
export * from './client-diagnostics.js';
import { contactsApiContracts } from './contacts.js';
export * from './contacts.js';
import { identitiesApiContracts } from './identities.js';
export * from './identities.js';
import { nfcApiContracts } from './nfc.js';
export * from './nfc.js';
import { presenceApiContracts } from './presence.js';
export * from './presence.js';
import { barRealtimeV2TicketSchema, barOpenTabsSnapshotSchema, barOpenTabsDeltaQuerySchema, barOpenTabsDeltaSchema } from './realtime.js';
export * from './realtime.js';

export const coreInfoSchema = z.object({
  product: z.literal('Bonni Core'), branch: z.literal('x'), version: z.string().min(1),
  language: z.literal('TypeScript'), framework: z.literal('NestJS'), httpAdapter: z.literal('Fastify'),
  stage: z.literal('ported'), featureParity: z.literal(false), verificationStatus: z.literal('baseline-tested'),
});
export const capabilitySchema = z.object({ id: z.string(), label: z.string(), state: z.enum(['native', 'pending']) });
export const capabilityQuerySchema = z.object({ state: z.enum(['native', 'pending']).optional() }).strict();
export const capabilityListSchema = z.object({ items: z.array(capabilitySchema) });
export const realtimeNoticeSchema = z.object({
  type: z.literal('invalidate'), topic: z.literal('stueberl.bar'), revision: z.number().int().nonnegative(),
}).strict();
export const realtimeTicketSchema = z.object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/), path: z.literal('/api/realtime/stueberl'), leaseMs: z.number().int().positive().max(30000) }).strict();
export const pdfJobSchema = z.object({
  documentId: z.string().min(1).max(180), operation: z.enum(['pdf', 'ocr']),
  sourceVersion: z.string().min(1).max(180),
}).strict();

// Transport schemas must remain JSON-Schema representable. Domain transforms
// and authorization stay server-side; consumers import these Zod objects directly.
export const apiContracts = {
  ...contactsApiContracts,
  ...identitiesApiContracts,
  ...nfcApiContracts,
  ...presenceApiContracts,
  barTicketV2: { auth: true, method: 'POST', path: '/api/realtime/stueberl/v2/ticket', query: z.object({}).strict(), response: barRealtimeV2TicketSchema },
  barOpenTabsSnapshot: { auth: true, method: 'GET', path: '/api/realtime/stueberl/v2/snapshot', query: z.object({}).strict(), response: barOpenTabsSnapshotSchema },
  barOpenTabsDelta: { auth: true, method: 'GET', path: '/api/realtime/stueberl/v2/delta', query: barOpenTabsDeltaQuerySchema, response: barOpenTabsDeltaSchema },
  health: { auth: false, method: 'GET', path: '/api/health', query: z.object({}).strict(), response: runtimeLiveSchema },
  healthLive: { auth: false, method: 'GET', path: '/api/health/live', query: z.object({}).strict(), response: runtimeLiveSchema },
  healthReady: { auth: false, method: 'GET', path: '/api/health/ready', query: z.object({}).strict(), response: runtimeReadySchema, responseStatuses: [200, 503] as const },
  healthLocalUpdateReady: { auth: false, method: 'GET', path: '/api/health/local-update-ready', query: z.object({}).strict(), response: runtimeLocalUpdateReadySchema, responseStatuses: [200, 503] as const },
  healthUpdateProbe: { auth: false, method: 'GET', path: '/api/health/update-probe', query: z.object({}).strict(), response: runtimeUpdateProbeSchema, responseStatuses: [200, 503] as const },
  runtimeLive: { auth: false, method: 'GET', path: '/api/runtime', query: z.object({}).strict(), response: runtimeLiveSchema },
  runtimeSlot: { auth: false, method: 'GET', path: '/api/runtime/slot', query: z.object({}).strict(), response: runtimeSlotResponseSchema },
  runtimeReady: { auth: false, method: 'GET', path: '/api/runtime/ready', query: z.object({}).strict(), response: runtimeReadySchema, responseStatuses: [200, 503] as const },
  runtimeFallback: { auth: false, method: 'GET', path: '/api/runtime/notlauf', query: z.object({}).strict(), response: runtimeFallbackSchema, responseStatuses: [200, 503] as const },
  systemRuntimeLive: { auth: false, method: 'GET', path: '/api/system/runtime', query: z.object({}).strict(), response: runtimeLiveSchema },
  systemRuntimeReady: { auth: false, method: 'GET', path: '/api/system/runtime/ready', query: z.object({}).strict(), response: runtimeReadySchema, responseStatuses: [200, 503] as const },
  coreInfo: { auth: false, method: 'GET', path: '/api/core', query: z.object({}).strict(), response: coreInfoSchema },
  capabilities: { auth: false, method: 'GET', path: '/api/core/capabilities', query: capabilityQuerySchema, response: capabilityListSchema },
  barTicket: { auth: true, method: 'POST', path: '/api/realtime/stueberl/ticket', query: z.object({}).strict(), response: realtimeTicketSchema },
  clientLog: { auth: false, method: 'POST', path: '/api/debug/client-log', query: z.object({}).strict(), body: clientLogInputSchema,
    response: clientDiagnosticAcceptedSchema, successStatus: 202, optionalBody: true },
  operationDiagnostic: { auth: true, method: 'POST', path: '/api/debug/operations', query: z.object({}).strict(), body: operationDiagnosticInputSchema,
    response: clientDiagnosticAcceptedSchema, successStatus: 202,
    errorResponses: { 400: operationDiagnosticErrorSchema, 401: operationDiagnosticErrorSchema, 403: operationDiagnosticErrorSchema, 429: operationDiagnosticErrorSchema } },
} as const;
export type CoreInfoResponse = z.infer<typeof coreInfoSchema>;
export type PdfJob = z.infer<typeof pdfJobSchema>;
export type RuntimeReadyResponse = z.infer<typeof runtimeReadySchema>;
export type RuntimeLocalUpdateReadyResponse = z.infer<typeof runtimeLocalUpdateReadySchema>;
export type RuntimeUpdateProbeResponse = z.infer<typeof runtimeUpdateProbeSchema>;

export function createOpenApiDocument(version: string) {
  const paths: Record<string, unknown> = {};
  for (const [operationId, contract] of Object.entries(apiContracts)) {
    const query = z.toJSONSchema(contract.query, { target: 'openapi-3.0', io: 'input' });
    const response = { description: 'Validated response', headers: { 'Request-Id': { schema: { type: 'string', format: 'uuid' }, description: 'Server-generated technical request identifier' } }, content: { 'application/json': {
      schema: z.toJSONSchema(contract.response, { target: 'openapi-3.0', io: 'output' }),
    } } };
    const successStatus = 'successStatus' in contract ? contract.successStatus : 200;
    const errorResponses = 'errorResponses' in contract ? Object.fromEntries(Object.entries(contract.errorResponses).map(([status, schema]) => [status, {
      description: 'Request refused', headers: response.headers,
      content: { 'application/json': { schema: z.toJSONSchema(schema, { target: 'openapi-3.0', io: 'output' }) } },
    }])) : {};
    const pathParams = 'params' in contract ? z.toJSONSchema(contract.params, { target: 'openapi-3.0', io: 'input' }) : undefined;
    const requestHeaders = 'headers' in contract ? z.toJSONSchema(contract.headers, { target: 'openapi-3.0', io: 'input' }) : undefined;
    paths[contract.path] = { ...(paths[contract.path] as object | undefined), [contract.method.toLowerCase()]: {
      operationId, security: contract.auth ? ['authKind' in contract && contract.authKind === 'presence-bridge' ? { presenceBridgeAuth: [] } : { bearerAuth: [] }] : [],
      parameters: [...Object.entries(pathParams?.properties ?? {}).map(([name, schema]) => ({ name, in: 'path', required: true, schema })), ...Object.entries(query.properties ?? {}).map(([name, schema]) => ({
        name, in: 'query', required: query.required?.includes(name) ?? false, schema,
      })), ...Object.entries(requestHeaders?.properties ?? {}).map(([name, schema]) => ({ name, in: 'header',
        required: requestHeaders?.required?.includes(name) ?? false, schema }))],
      ...('body' in contract ? { requestBody: {
        required: !('optionalBody' in contract && contract.optionalBody),
        content: { 'application/json': { schema: z.toJSONSchema(contract.body, { target: 'openapi-3.0', io: 'input' }) } },
      } } : {}),
      responses: {
        [String(successStatus)]: response,
        ...('responseStatuses' in contract ? { '503': { ...response, description: 'Runtime or update gate is not ready' } } : {}),
        '400': { description: 'Invalid request' },
        ...errorResponses,
      },
    } };
  }
  const hub = createHubOpenApiDocument();
  return { 'x-bonni-module-ports': hub['x-bonni-module-ports'], components: { schemas: hub.components.schemas, securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' }, presenceBridgeAuth: { type: 'http', scheme: 'bearer', description: 'Separately scoped presence bridge token; a Core session is not valid here.' } } }, openapi: '3.0.3', info: { title: 'Bonni Core API', version,
    description: 'Only explicitly migrated contracts are listed. Existing app routes retain their authorization and are not claimed as fully documented.' }, paths };
}
