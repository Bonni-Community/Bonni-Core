// Keep the Hub producer and envelope checks in the normal signed root test
// phase. Fixtures are disposable and never use production trust or keys.
await import(new URL('../apps/backend/tests/certified-hub-prepare.test.mjs', import.meta.url).href);
await import(new URL('../apps/backend/tests/hub-addon-signature.test.mjs', import.meta.url).href);
