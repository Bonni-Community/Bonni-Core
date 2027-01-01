import { z } from 'zod';

export const BAR_OPEN_TABS_SCOPE = 'stueberl.bar.open-tabs' as const;
export const realtimeRevisionSchema = z.string().regex(/^(0|[1-9][0-9]{0,18})$/).refine(value => BigInt(value) <= 9223372036854775807n);
export const realtimeCursorSchema = z.object({ scope: z.literal(BAR_OPEN_TABS_SCOPE), streamId: z.uuid(), revision: realtimeRevisionSchema }).strict();
const itemSchema = z.object({ id: z.string(), productId: z.string(), productVersionId: z.string().nullish(), quantity: z.number(), unitPrice: z.number(), unitPriceCents: z.number(), totalPrice: z.number(), totalPriceCents: z.number(), amount: z.number(), product: z.object({ id: z.string(), productVersionId: z.string().nullish(), name: z.string(), price: z.number(), priceCents: z.number() }).strict() }).strict();
const tabSchema = z.object({ id: z.string(), memberId: z.string(), eventId: z.string().nullable(), event: z.object({ id: z.string(), title: z.string(), source: z.string().nullish(), kind: z.string().nullish(), startAt: z.string().nullish(), endAt: z.string().nullish(), location: z.string().nullish() }).strict().nullable(), status: z.string(), openedAt: z.string(), totalAmount: z.number(), totalAmountCents: z.number(), items: z.array(itemSchema) }).strict();
/** Only App-owned open tabs are versioned. Core member eligibility and Hub stock
 * remain outside this stream and retain their existing HTTP contracts. */
export const barOpenTabsSnapshotSchema = realtimeCursorSchema.extend({ type: z.literal('snapshot'), generatedAt: z.iso.datetime(), validUntil: z.iso.datetime(), data: z.object({ openBierdeckelByMember: z.record(z.string(), tabSchema) }).strict() }).strict();
export const barOpenTabsNoticeSchema = realtimeCursorSchema.extend({ type: z.literal('invalidate'), eventId: z.uuid() }).strict();
export const barOpenTabsDeltaQuerySchema = z.object({ streamId: z.uuid(), afterRevision: realtimeRevisionSchema, limit: z.coerce.number().int().min(1).max(1000).default(1000) }).strict();
export const barOpenTabsDeltaSchema = realtimeCursorSchema.extend({ type: z.literal('delta'), afterRevision: realtimeRevisionSchema, reset: z.boolean(), events: z.array(barOpenTabsNoticeSchema).max(1000), hasMore: z.boolean() }).strict();
export const barRealtimeV2TicketSchema = z.object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/), path: z.literal('/api/realtime/stueberl/v2'), leaseMs: z.number().int().positive().max(30000), protocol: z.literal('bonni.v2') }).strict();
export type BarRealtimeCursor = z.infer<typeof realtimeCursorSchema>;
export type BarOpenTabsSnapshot = z.infer<typeof barOpenTabsSnapshotSchema>;
export type BarOpenTabsNotice = z.infer<typeof barOpenTabsNoticeSchema>;
export type BarOpenTabsDelta = z.infer<typeof barOpenTabsDeltaSchema>;
export type BarOpenTabsDeltaQuery = z.infer<typeof barOpenTabsDeltaQuerySchema>;
export type BarOpenTabsDeltaRequest = z.input<typeof barOpenTabsDeltaQuerySchema>;
