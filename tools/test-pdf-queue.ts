// Preserve the historical acceptance entry point while exercising the durable
// SQL outbox rather than the former in-memory transport fixture.
await import('./test-registered-pdf-queue.ts');
