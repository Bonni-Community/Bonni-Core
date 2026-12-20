import { Router } from '@bonni/core-http';

import { getOverviewController } from "./overview.controller.js";

export const systemOverviewRouter = Router();

systemOverviewRouter.get("/", getOverviewController);
