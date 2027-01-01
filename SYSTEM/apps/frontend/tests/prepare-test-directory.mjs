import { mkdir } from 'node:fs/promises';

// npm workspaces hoist dependencies to the repository root. Browser fixtures
// still need a local temporary directory whose ESM imports resolve that tree.
await mkdir(new URL('../node_modules/', import.meta.url), { recursive: true });
