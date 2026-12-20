import type { Request, Response } from '@bonni/core-http';

import { getSystemOverview } from "./overview.service.js";

export async function getOverviewController(_req: Request, res: Response) {
  res.json(await getSystemOverview());
}
