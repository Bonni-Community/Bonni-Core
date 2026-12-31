import type { Request, Response } from '@bonni/core-http';

export function notFound(_req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.status(404).json({
    error: "NOT_FOUND",
    message: "Route not found"
  });
}
