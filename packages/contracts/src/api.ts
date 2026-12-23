import { z } from 'zod';

export const coreInfoSchema = z.object({
  product: z.literal('Bonni Core'), branch: z.literal('x'), version: z.string().min(1),
  language: z.literal('TypeScript'), framework: z.literal('NestJS'), httpAdapter: z.literal('Fastify'),
  stage: z.literal('ported'), featureParity: z.literal(false), verificationStatus: z.literal('baseline-tested'),
});
export const runtimeLiveSchema = z.object({
  ok: z.literal(true), state: z.literal('live'),
  runtime: z.object({
    slotName: z.string(), slotRole: z.enum(['active', 'emergency', 'candidate', 'previous', 'idle', 'installer']),
    version: z.string(), imageVersion: z.string().nullable(), updateProbeMode: z.boolean(),
    emergencyHoldDays: z.number(), bootKeyRequired: z.boolean(), startedAt: z.iso.datetime(),
    uptimeSeconds: z.number().int().nonnegative(), pid: z.number().int().positive(),
  }).strict(), checkedAt: z.iso.datetime(),
}).strict();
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
  health: { auth: false, method: 'GET', path: '/api/health', query: z.object({}).strict(), response: runtimeLiveSchema },
  healthLive: { auth: false, method: 'GET', path: '/api/health/live', query: z.object({}).strict(), response: runtimeLiveSchema },
  coreInfo: { auth: false, method: 'GET', path: '/api/core', query: z.object({}).strict(), response: coreInfoSchema },
  capabilities: { auth: false, method: 'GET', path: '/api/core/capabilities', query: capabilityQuerySchema, response: capabilityListSchema },
  barTicket: { auth: true, method: 'POST', path: '/api/realtime/stueberl/ticket', query: z.object({}).strict(), response: realtimeTicketSchema },
} as const;
export type CoreInfoResponse = z.infer<typeof coreInfoSchema>;
export type PdfJob = z.infer<typeof pdfJobSchema>;

export function createOpenApiDocument(version: string) {
  const paths: Record<string, unknown> = {};
  for (const [operationId, contract] of Object.entries(apiContracts)) {
    const query = z.toJSONSchema(contract.query, { target: 'openapi-3.0', io: 'input' });
    paths[contract.path] = { [contract.method.toLowerCase()]: {
      operationId, security: contract.auth ? [{ bearerAuth: [] }] : [],
      parameters: Object.entries(query.properties ?? {}).map(([name, schema]) => ({
        name, in: 'query', required: query.required?.includes(name) ?? false, schema,
      })),
      responses: {
        '200': { description: 'Validated response', headers: { 'Request-Id': { schema: { type: 'string', format: 'uuid' }, description: 'Server-generated technical request identifier' } }, content: { 'application/json': {
          schema: z.toJSONSchema(contract.response, { target: 'openapi-3.0', io: 'output' }),
        } } },
        '400': { description: 'Invalid request' },
      },
    } };
  }
  return { components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } } }, openapi: '3.0.3', info: { title: 'Bonni Core x contracts', version,
    description: 'Only explicitly migrated contracts are listed. Existing app routes retain their authorization and are not claimed as fully documented.' }, paths };
}
