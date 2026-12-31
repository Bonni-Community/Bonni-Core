import { assertCoreRuntimeBindings } from '../../backend/dist/system/integrity/core-integrity-bootstrap.js';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
export async function createApplication(surface: 'platform' | 'local' | 'emergency' = 'platform'): Promise<NestFastifyApplication> {
  assertCoreRuntimeBindings();
  const runtime = await import('@bonni/core-backend-x/apps');
  const group = await (surface === 'platform' ? runtime.createPlatformApp() : surface === 'local'
    ? runtime.createLocalSystemApp() : runtime.createRedundantSystemApp());
  return group.createNestApplication();
}
