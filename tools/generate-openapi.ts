import { writeFile } from 'node:fs/promises';
import { CORE_X_VERSION, createOpenApiDocument } from '@bonni/core-contracts';
await writeFile(new URL('../packages/sdk/openapi.json', import.meta.url), JSON.stringify(createOpenApiDocument(CORE_X_VERSION), null, 2) + '\n');
