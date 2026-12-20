import type { NextFunction, Request, Response } from '@bonni/core-http';

export function emergencyReadOnlyMethodGuard(
  req: Request,
  res: Response,
  next: NextFunction,
): void;
