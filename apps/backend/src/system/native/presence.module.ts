import { Body, Catch, Controller, Get, HttpCode, Injectable, Module, Param, Post, Req, UnauthorizedException,
  UseFilters, UseGuards, UseInterceptors, type ArgumentMetadata, type ArgumentsHost, type CallHandler,
  type ExecutionContext, type ExceptionFilter, type NestInterceptor } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Request, Response, NextFunction } from '@bonni/core-http';
import { map } from 'rxjs';
import { createZodDto, ZodSerializerDto, ZodSerializerInterceptor, ZodValidationException, ZodValidationPipe } from 'nestjs-zod';
import { presenceMarkSchema, presenceSettingsSchema, presenceBridgeCreateSchema, presenceStateSchema,
  presenceSettingsResponseSchema, presenceOverviewSchema, presenceBridgesSchema, presenceBridgeCreatedSchema,
  presenceBridgeRevokedSchema, presenceCountsSchema, presenceBridgeMemberSchema } from '@bonni/core-contracts';
import { presenceService } from '../../platform/security/presence/index.js';
import { nfcService } from '../../platform/security/nfc/index.js';
import { NfcError, type NfcActor } from '../../platform/security/nfc/service.js';
import { getVerifiedRequestIdentity } from '../../platform/auth/request-identity/request-identity-context.js';
import { VerifiedCoreSessionGuard } from './core-native.module.js';
import { logError } from '../../core/logger/errorLogger.js';

export class PresenceMarkDto extends createZodDto(presenceMarkSchema) {}
export class PresenceSettingsDto extends createZodDto(presenceSettingsSchema) {}
export class PresenceBridgeCreateDto extends createZodDto(presenceBridgeCreateSchema) {}
export class PresenceStateDto extends createZodDto(presenceStateSchema) {}
export class PresenceSettingsResponseDto extends createZodDto(presenceSettingsResponseSchema) {}
export class PresenceOverviewDto extends createZodDto(presenceOverviewSchema) {}
export class PresenceBridgesDto extends createZodDto(presenceBridgesSchema) {}
export class PresenceBridgeCreatedDto extends createZodDto(presenceBridgeCreatedSchema) {}
export class PresenceBridgeRevokedDto extends createZodDto(presenceBridgeRevokedSchema) {}
export class PresenceCountsDto extends createZodDto(presenceCountsSchema) {}
export class PresenceBridgeMemberDto extends createZodDto(presenceBridgeMemberSchema) {}

@Injectable()
export class PresenceManagementSource {
  service = presenceService;
  nfc = nfcService;
  readActorId(): string {
    const identity = getVerifiedRequestIdentity();
    if (!identity) throw new UnauthorizedException({ error: 'UNAUTHORIZED' });
    return identity.accountId;
  }
  readResolvedActor(request: FastifyRequest): NfcActor {
    const accountId = this.readActorId();
    // This object was produced by the full existing Core ingress, not JSON.
    // Keep its resolved permission spelling for the existing NFC service.
    const auth: unknown = Reflect.get(request.raw, 'auth');
    if (!auth || typeof auth !== 'object' || Reflect.get(auth, 'accountId') !== accountId
      || !Array.isArray(Reflect.get(auth, 'roles')) || !Array.isArray(Reflect.get(auth, 'permissions')))
      throw new UnauthorizedException({ error: 'UNAUTHORIZED' });
    return auth as NfcActor;
  }
}
@Injectable()
export class PresenceInputPipe extends ZodValidationPipe {
  override transform(value: unknown, metadata: ArgumentMetadata) {
    try { return super.transform(value, metadata); }
    catch (error) {
      if (error instanceof ZodValidationException) throw new NfcError('PRESENCE_PAYLOAD_INVALID');
      throw error;
    }
  }
}
@Injectable()
export class PresenceNoStoreInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    context.switchToHttp().getResponse<FastifyReply>().header('Cache-Control', 'no-store');
    return next.handle();
  }
}
function datesAtJsonBoundary(value: unknown, depth = 0): unknown {
  if (depth > 20) throw new Error('PRESENCE_RESPONSE_INVALID');
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(child => datesAtJsonBoundary(child, depth + 1));
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, datesAtJsonBoundary(child, depth + 1)]));
  return value;
}
@Injectable()
export class PresenceDatesInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) { return next.handle().pipe(map(value => datesAtJsonBoundary(value))); }
}
@Catch()
@Injectable()
export class PresenceExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    if (reply.sent) return;
    reply.header('Cache-Control', 'no-store');
    if (error instanceof UnauthorizedException) { reply.status(error.getStatus()).send(error.getResponse()); return; }
    const known = error instanceof NfcError;
    if (!known) {
      try { void Promise.resolve(logError(new Error('PRESENCE_UNAVAILABLE'), { module: 'presence', code: 'PRESENCE_UNAVAILABLE' })).catch(() => undefined); }
      catch { /* The safe refusal is independent of diagnostic storage. */ }
    }
    reply.status(known ? error.statusCode : 503).send({ code: known ? error.code : 'PRESENCE_UNAVAILABLE' });
  }
}

@Controller(['api/system/user/presence', 'api/system/system/user/presence'])
@UseGuards(VerifiedCoreSessionGuard)
@UseFilters(PresenceExceptionFilter)
@UseInterceptors(PresenceNoStoreInterceptor, ZodSerializerInterceptor, PresenceDatesInterceptor)
export class PresenceManagementController {
  constructor(private readonly source: PresenceManagementSource) {}
  @Get() @RouteConfig({ bonniNative: true }) @ZodSerializerDto(PresenceOverviewDto)
  overview() { return this.source.service.overview(); }
  @Post() @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(PresenceStateDto)
  async mark(@Body(PresenceInputPipe) input: PresenceMarkDto, @Req() request: FastifyRequest) {
    const actorId = this.source.readActorId();
    const memberId = input.memberId || (await this.source.nfc.identify(input.code, this.source.readResolvedActor(request))).memberId;
    return this.source.service.mark(memberId, input.status, actorId, input.expectedVersion);
  }
  @Post('settings') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(PresenceSettingsResponseDto)
  settings(@Body(PresenceInputPipe) input: PresenceSettingsDto) { return this.source.service.setTimeoutMinutes(input.timeoutMinutes, this.source.readActorId()); }
  @Get('bridges') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(PresenceBridgesDto)
  bridges() { return this.source.service.listBridges(); }
  @Post('bridges') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(PresenceBridgeCreatedDto)
  createBridge(@Body(PresenceInputPipe) input: PresenceBridgeCreateDto) { return this.source.service.createBridge(input.label, input.scope, this.source.readActorId()); }
  // The old endpoint ignored its request body, including unknown fields.
  @Post('bridges/:id/revoke') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(PresenceBridgeRevokedDto)
  revokeBridge(@Param('id') id: string) { return this.source.service.revokeBridge(id, this.source.readActorId()); }
}
@Controller(['api/system/user/presence', 'api/system/users/presence', 'api/system/system/user/presence'])
export class LocalPresenceManagementController extends PresenceManagementController {
  constructor(source: PresenceManagementSource) { super(source); }
}

/** Compatibility ingress only. No router dispatch or domain operation occurs
 * here. Known GET/HEAD leaves reach the native bridge on the platform only. */
export function presenceBridgeIngressGuard(req: Request, res: Response, next: NextFunction) {
  res.setHeader('Cache-Control', 'no-store');
  const raw = String(req.originalUrl || req.url || '').split('?', 1)[0]!;
  const known = /^\/api\/bridge\/presence\/?$/i.test(raw)
    || /^\/api\/bridge\/presence\/members\/[^/]+\/?$/i.test(raw);
  if (known && ['GET', 'HEAD'].includes(req.method.toUpperCase())) { next(); return; }
  res.setHeader('Allow', 'GET'); res.status(405).json({ code: 'PRESENCE_BRIDGE_READ_ONLY' });
}

@Controller('api/bridge/presence')
@UseFilters(PresenceExceptionFilter)
@UseInterceptors(PresenceNoStoreInterceptor, ZodSerializerInterceptor, PresenceDatesInterceptor)
export class PresenceBridgeController {
  constructor(private readonly source: PresenceManagementSource) {}
  @Get() @RouteConfig({ bonniNative: true }) @ZodSerializerDto(PresenceCountsDto)
  read(@Req() request: FastifyRequest) { return this.source.service.readBridge(request.headers.authorization, undefined, request.ip || 'unknown'); }
  @Get('members/:memberId') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(PresenceBridgeMemberDto)
  member(@Param('memberId') memberId: string, @Req() request: FastifyRequest) { return this.source.service.readBridge(request.headers.authorization, memberId, request.ip || 'unknown'); }
}
const providers = [PresenceManagementSource, VerifiedCoreSessionGuard, PresenceInputPipe, PresenceNoStoreInterceptor,
  PresenceDatesInterceptor, PresenceExceptionFilter, ZodSerializerInterceptor];
@Module({ controllers: [PresenceManagementController], providers })
export class PresenceManagementModule {}
@Module({ controllers: [LocalPresenceManagementController], providers })
export class LocalPresenceManagementModule {}
@Module({ controllers: [PresenceBridgeController], providers })
export class PresenceBridgeModule {}
