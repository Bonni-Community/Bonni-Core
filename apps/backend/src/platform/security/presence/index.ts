import { getServerPrismaClient } from "../../../core/database/database.js";
import { env } from "../../../core/config/env.js";
import { createPresenceService } from "./service.js";
export const presenceService = createPresenceService(getServerPrismaClient("core"), env.MASTER_KEY);
