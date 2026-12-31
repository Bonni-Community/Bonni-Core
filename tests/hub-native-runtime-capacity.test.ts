// Register the actual JavaScript Hub integration checks in the normal root
// test phase, which otherwise selects only tests/*.test.ts.
await import(new URL('../apps/backend/tests/hub-native-runtime-capacity.test.mjs', import.meta.url).href);
