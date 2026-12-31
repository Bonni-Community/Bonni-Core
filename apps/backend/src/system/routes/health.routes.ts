import { Router } from '@bonni/core-http';

// Every /api/health endpoint is owned by RuntimeHealthModule on platform,
// local and emergency listeners. Keep the empty mount until the remaining
// system router is migrated; it contributes no generated controller routes.
export const healthRouter = Router();
