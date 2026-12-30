import {
  Body, Catch, Controller, HttpCode, Injectable, Module, Post,
  Req, UseFilters, UseGuards, UseInterceptors, type ArgumentMetadata,
  type ArgumentsHost, type CanActivate, type ExceptionFilter, type ExecutionContext,
} from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  createZodDto, ZodSerializerDto, ZodSerializerInterceptor,
  ZodValidationException, ZodValidationPipe,
} from 'nestjs-zod';
import {
  clientLogInputSchema, clientDiagnosticAcceptedSchema, operationDiagnosticInputSchema, operationDiagnosticEnvelopeSchema,
  type ClientLogInput, type OperationDiagnosticEnvelope,
} from '@bonni/core-contracts';
import { getVerifiedRequestIdentity, type RequestIdentity } from '../../platform/auth/request-identity/request-identity-context.js';
import { diagnosticCatalog, diagnosticCode } from '../../core/logger/diagnostic-journal.js';
import { logger } from '../../core/logger/logger.js';
import { logError } from '../../core/logger/errorLogger.js';
import { safeLogPath } from '../../core/logger/http-log-context.js';

export class ClientLogInputDto extends createZodDto(clientLogInputSchema) {}
export class OperationDiagnosticInputDto extends createZodDto(operationDiagnosticEnvelopeSchema) {}
export class ClientDiagnosticAcceptedDto extends createZodDto(clientDiagnosticAcceptedSchema) {}

type OperationErrorCode = 'DIAGNOSTIC_ACCESS_DENIED' | 'DIAGNOSTIC_EVENT_INVALID' | 'DIAGNOSTIC_RATE_LIMITED';
class OperationDiagnosticError extends Error {
  constructor(readonly statusCode: number, readonly code: OperationErrorCode) { super(code); }
}

@Injectable()
export class ClientLogInputPipe extends ZodValidationPipe {
  override transform(value: unknown, metadata: ArgumentMetadata) {
    try { return super.transform(value ?? {}, metadata); }
    catch (error) {
      // The former client-log parser reached the standard 500 error handler.
      // Keep that public contract while excluding submitted values from logs.
      if (error instanceof ZodValidationException) throw new Error('CLIENT_DIAGNOSTIC_REQUEST_FAILED');
      throw error;
    }
  }
}

@Injectable()
export class OperationDiagnosticInputPipe extends ZodValidationPipe {
  override transform(value: unknown, metadata: ArgumentMetadata) {
    try { return super.transform(value, metadata); }
    catch (error) {
      if (error instanceof ZodValidationException) throw new OperationDiagnosticError(400, 'DIAGNOSTIC_EVENT_INVALID');
      throw error;
    }
  }
}

/** Injectable boundary; the existing Winston privacy projection remains the
 * destination. Neither controller stores request payloads or credentials. */
@Injectable()
export class ClientDiagnosticsSource {
  identity() { return getVerifiedRequestIdentity(); }
  now() { return Date.now(); }
  client(input: ClientLogInput) {
    logger.log(input.level, input.label, { module: input.module, side: input.side, source: 'client-log', data: input.data });
  }
  operation(level: 'error' | 'info', data: Record<string, unknown>) {
    logger.log(level, 'MODULE_DIAGNOSTIC_EVENT', data);
  }
  failed(request: FastifyRequest) {
    logError(new Error('CLIENT_DIAGNOSTIC_REQUEST_FAILED'), {
      module: 'middleware', method: request.method, path: safeLogPath(request.routeOptions.url),
    });
  }
}

@Injectable()
export class ClientLogService {
  constructor(private readonly source: ClientDiagnosticsSource) {}
  report(input: ClientLogInput) { this.source.client(input); return { ok: true as const }; }
}

@Injectable()
export class OperationDiagnosticsService {
  private readonly rates = new Map<string, { at: number; count: number }>();
  constructor(private readonly source: ClientDiagnosticsSource) {}

  report(data: OperationDiagnosticEnvelope, actor: RequestIdentity) {
    // Object.hasOwn intentionally preserves the prior catalog-key semantics,
    // including accepted JSON arrays that coerce to a known catalog key.
    const phase = data.phase as PropertyKey, workflow = data.workflow as PropertyKey;
    if (!Object.hasOwn(diagnosticCatalog.stages, phase || '') || !Object.hasOwn(diagnosticCatalog.workflows, workflow || '')) {
      throw new OperationDiagnosticError(400, 'DIAGNOSTIC_EVENT_INVALID');
    }
    if (actor.type !== 'ADMIN' && !actor.allowedApps.includes(data.moduleId)) throw new OperationDiagnosticError(403, 'DIAGNOSTIC_ACCESS_DENIED');
    if (!operationDiagnosticInputSchema.safeParse(data).success) throw new OperationDiagnosticError(400, 'DIAGNOSTIC_EVENT_INVALID');
    const time = this.source.now();
    for (const [key, value] of this.rates) if (time - value.at >= 60_000) this.rates.delete(key);
    let rate = this.rates.get(actor.accountId);
    if (!rate) {
      if (this.rates.size >= 2_000) throw new OperationDiagnosticError(429, 'DIAGNOSTIC_RATE_LIMITED');
      rate = { at: time, count: 0 }; this.rates.set(actor.accountId, rate);
    }
    if (++rate.count > 600) throw new OperationDiagnosticError(429, 'DIAGNOSTIC_RATE_LIMITED');
    const failed = diagnosticCatalog.stages[phase][1] === 'failed';
    this.source.operation(failed ? 'error' : 'info', {
      ...data, ...(data.code ? { code: diagnosticCode(data.code) } : failed ? { code: 'DIAGNOSTIC_UNKNOWN_ERROR' } : {}), source: 'browser',
    });
    return { ok: true as const };
  }
}

const verifiedReporter = Symbol('bonni.native-diagnostic-reporter');
type OperationRequest = FastifyRequest & { [verifiedReporter]?: RequestIdentity };

@Injectable()
export class OperationDiagnosticIdentityGuard implements CanActivate {
  constructor(private readonly source: ClientDiagnosticsSource) {}
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<OperationRequest>(), actor = this.source.identity();
    if (!actor || (request.raw as FastifyRequest['raw'] & { bonniIdentityVerified?: boolean }).bonniIdentityVerified !== true) {
      throw new OperationDiagnosticError(401, 'DIAGNOSTIC_ACCESS_DENIED');
    }
    request[verifiedReporter] = actor;
    return true;
  }
}

@Catch()
@Injectable()
export class ClientDiagnosticsExceptionFilter implements ExceptionFilter {
  constructor(private readonly source: ClientDiagnosticsSource) {}
  catch(error: unknown, host: ArgumentsHost) {
    const context = host.switchToHttp(), reply = context.getResponse<FastifyReply>();
    if (reply.sent) return;
    if (error instanceof OperationDiagnosticError) {
      reply.status(error.statusCode).send({ code: error.code }); return;
    }
    try { this.source.failed(context.getRequest<FastifyRequest>()); } catch { /* Reporting cannot prevent a safe response. */ }
    const failure = error as { statusCode?: number; status?: number; code?: string; message?: string; details?: unknown } | null;
    const candidate = typeof failure?.statusCode === 'number' ? failure.statusCode : failure?.status;
    const status = typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate : 500;
    reply.header('Cache-Control', 'no-store').status(status).send({
      error: status >= 500 ? 'INTERNAL_SERVER_ERROR' : failure?.code || failure?.message || 'REQUEST_ERROR',
      message: status >= 500 ? 'Unexpected server error' : failure?.message || 'Request failed',
      ...(status < 500 && failure?.details !== undefined ? { details: failure.details } : {}),
    });
  }
}

@Controller('api/debug')
@UseFilters(ClientDiagnosticsExceptionFilter)
@UseInterceptors(ZodSerializerInterceptor)
export class ClientLogController {
  constructor(private readonly client: ClientLogService) {}
  @Post('client-log')
  @HttpCode(202)
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(ClientDiagnosticAcceptedDto)
  report(@Body(ClientLogInputPipe) input: ClientLogInputDto) { return this.client.report(input); }
}

@Controller('api/debug')
@UseFilters(ClientDiagnosticsExceptionFilter)
@UseInterceptors(ZodSerializerInterceptor)
export class OperationDiagnosticsController {
  constructor(private readonly operations: OperationDiagnosticsService) {}
  @Post('operations')
  @HttpCode(202)
  @RouteConfig({ bonniNative: true })
  @UseGuards(OperationDiagnosticIdentityGuard)
  @ZodSerializerDto(ClientDiagnosticAcceptedDto)
  report(@Req() request: OperationRequest, @Body(OperationDiagnosticInputPipe) input: OperationDiagnosticInputDto) {
    return this.operations.report(input, request[verifiedReporter]!);
  }
}

const commonProviders = [ClientDiagnosticsSource, ClientLogService, ClientLogInputPipe, ClientDiagnosticsExceptionFilter, ZodSerializerInterceptor];
@Module({ controllers: [ClientLogController, OperationDiagnosticsController], providers: [
  ...commonProviders, OperationDiagnosticsService, OperationDiagnosticInputPipe, OperationDiagnosticIdentityGuard,
] })
export class ClientDiagnosticsModule {}

/** Local keeps its existing client-log endpoint; operations remains absent. */
@Module({ controllers: [ClientLogController], providers: commonProviders })
export class LocalClientDiagnosticsModule {}
