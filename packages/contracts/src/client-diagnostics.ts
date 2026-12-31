import { z } from 'zod';

/** Compatibility contract: unknown fields are stripped; null/absent HTTP bodies
 * are treated as an empty object by the native client-log input pipe. */
export const clientLogInputSchema = z.object({
  side: z.string().optional().default('frontend'),
  module: z.string().optional().default('frontend'),
  level: z.enum(['debug', 'info', 'warn', 'error']).optional().default('info'),
  label: z.string().optional().default('CLIENT_LOG'),
  data: z.unknown().optional().default(null),
});

/** Catalog membership remains a Core service rule. Optional projection fields
 * deliberately retain their historical unknown input types: the diagnostic
 * journal performs their safe projection instead of rejecting an app request.
 * Fractional measurements are valid and retain the original inclusive bounds. */
export const operationDiagnosticEnvelopeSchema = z.object({
  moduleId: z.string().regex(/^(?:app|addon|plugin|bridge)\.[a-z0-9][a-z0-9.-]{0,158}[a-z0-9]$/),
  operationId: z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i),
  phase: z.unknown(),
  workflow: z.unknown(),
  code: z.unknown().optional(),
  statusCode: z.unknown().optional(),
  durationMs: z.unknown().optional(),
  fileSize: z.unknown().optional(),
  appVersion: z.unknown().optional(),
  expectedVersion: z.unknown().optional(),
  browser: z.unknown().optional(),
  userGesture: z.unknown().optional(),
}).strict();

/** App access historically precedes numeric validation. Both phases derive
 * from one field list while preserving that observable error ordering. */
export const operationDiagnosticInputSchema = operationDiagnosticEnvelopeSchema.extend({
  statusCode: z.number().min(0).max(599).optional(),
  durationMs: z.number().min(0).max(86_400_000).optional(),
  fileSize: z.number().min(0).max(100 * 1024 * 1024).optional(),
});

export const clientDiagnosticAcceptedSchema = z.object({ ok: z.literal(true) }).strict();
export const operationDiagnosticErrorSchema = z.object({ code: z.enum([
  'DIAGNOSTIC_ACCESS_DENIED', 'DIAGNOSTIC_EVENT_INVALID', 'DIAGNOSTIC_RATE_LIMITED',
]) }).strict();

export type ClientLogInput = z.output<typeof clientLogInputSchema>;
export type OperationDiagnosticInput = z.output<typeof operationDiagnosticInputSchema>;
export type OperationDiagnosticEnvelope = z.output<typeof operationDiagnosticEnvelopeSchema>;
