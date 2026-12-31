import type { NextFunction, Request, Response } from '@bonni/core-http';

export function isEmergencyRepairRequest(req: Request): boolean;

export function emergencyReadOnlyMethodGuard(
  req: Request,
  res: Response,
  next: NextFunction,
): void;
