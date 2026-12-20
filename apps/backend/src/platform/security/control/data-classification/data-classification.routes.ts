import { Router } from '@bonni/core-http';

import { getSystemDataClassificationOverviewController } from "./data-classification.controller.js";

export const systemDataClassificationRouter = Router();

systemDataClassificationRouter.get("/", getSystemDataClassificationOverviewController);
