import { Router } from '@bonni/core-http';

import { getSystemSecurityPrivacyOverviewController } from "./overview.controller.js";

export const systemSecurityOverviewRouter = Router();

systemSecurityOverviewRouter.get("/", getSystemSecurityPrivacyOverviewController);
