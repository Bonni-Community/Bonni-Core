import type { Request, Response } from '@bonni/core-http';

import { getDataClassificationOverview } from "./data-classification.service.js";

export async function getSystemDataClassificationOverviewController(_req: Request, res: Response) {
  res.json(await getDataClassificationOverview());
}
