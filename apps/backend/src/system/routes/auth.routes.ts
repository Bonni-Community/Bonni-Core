import { Router } from '@bonni/core-http';
import { authRoutes } from "../../platform/auth/routes/index.js";

const router = Router();

router.use("/auth", authRoutes);

export default router;
