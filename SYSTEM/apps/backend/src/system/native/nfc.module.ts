import { Body, Catch, Controller, Get, HttpCode, Injectable, Module, Param, Post,
  UnauthorizedException, UseFilters, UseGuards, UseInterceptors, type ArgumentMetadata,
  type ArgumentsHost, type CallHandler, type ExceptionFilter, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply } from 'fastify';
import { map } from 'rxjs';
import { createZodDto, ZodSerializerDto, ZodSerializerInterceptor, ZodValidationException, ZodValidationPipe } from 'nestjs-zod';
import { nfcRegisterSchema, nfcTagSchema, nfcTagListSchema, nfcRevokedSchema } from '@bonni/core-contracts';
import { nfcService } from '../../platform/security/nfc/index.js';
import { NfcError } from '../../platform/security/nfc/service.js';
import { getVerifiedRequestIdentity } from '../../platform/auth/request-identity/request-identity-context.js';
import { VerifiedCoreSessionGuard } from './core-native.module.js';
import { logError } from '../../core/logger/errorLogger.js';

export class NfcRegisterDto extends createZodDto(nfcRegisterSchema) {}
export class NfcTagDto extends createZodDto(nfcTagSchema) {}
export class NfcTagListDto extends createZodDto(nfcTagListSchema) {}
export class NfcRevokedDto extends createZodDto(nfcRevokedSchema) {}

@Injectable()
export class NfcManagementSource {
  // The module port and these native controllers use the very same domain
  // service. No legacy router/controller or separate credentials are created.
  service: Pick<typeof nfcService, 'list' | 'register' | 'revoke'> = nfcService;
  readActorId(): string {
    const identity = getVerifiedRequestIdentity();
    if (!identity) throw new NfcError('NFC_REQUEST_IDENTITY_REQUIRED', 401);
    return identity.accountId;
  }
}
@Injectable()
export class NfcInputPipe extends ZodValidationPipe {
  override transform(value: unknown, metadata: ArgumentMetadata) {
    try { return super.transform(value, metadata); }
    catch (error) {
      if (error instanceof ZodValidationException) throw new NfcError('NFC_PAYLOAD_INVALID');
      throw error;
    }
  }
}
@Injectable()
export class NfcNoStoreInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    context.switchToHttp().getResponse<FastifyReply>().header('Cache-Control', 'no-store');
    return next.handle();
  }
}
function datesAtJsonBoundary(value: unknown, depth = 0): unknown {
  if (depth > 20) throw new Error('NFC_RESPONSE_INVALID');
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(child => datesAtJsonBoundary(child, depth + 1));
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    // Keep every key so strict output validation rejects accidental secrets.
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, datesAtJsonBoundary(child, depth + 1)]));
  }
  return value;
}
@Injectable()
export class NfcDatesInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) { return next.handle().pipe(map(value => datesAtJsonBoundary(value))); }
}
@Catch()
@Injectable()
export class NfcExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    if (reply.sent) return;
    reply.header('Cache-Control', 'no-store');
    if (error instanceof UnauthorizedException) { reply.status(error.getStatus()).send(error.getResponse()); return; }
    const known = error instanceof NfcError;
    const code = known ? error.code : 'NFC_SERVICE_UNAVAILABLE';
    if (!known) {
      try { logError(new Error('NFC_SERVICE_UNAVAILABLE'), { module: 'nfc', code: 'NFC_SERVICE_UNAVAILABLE' }); } catch { /* Safe response remains available. */ }
    }
    reply.status(known ? error.statusCode : 503).send({ code, message: code });
  }
}

@Controller(['api/system/user/members/:memberId/nfc', 'api/system/system/user/members/:memberId/nfc'])
@UseGuards(VerifiedCoreSessionGuard)
@UseFilters(NfcExceptionFilter)
@UseInterceptors(NfcNoStoreInterceptor, ZodSerializerInterceptor, NfcDatesInterceptor)
export class NfcManagementController {
  constructor(private readonly source: NfcManagementSource) {}
  @Get() @RouteConfig({ bonniNative: true }) @ZodSerializerDto(NfcTagListDto)
  list(@Param('memberId') memberId: string) { return this.source.service.list(memberId); }
  @Post() @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(NfcTagDto)
  register(@Param('memberId') memberId: string, @Body(NfcInputPipe) input: NfcRegisterDto) {
    return this.source.service.register(memberId, input, this.source.readActorId());
  }
  @Post(':tagId/revoke') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(NfcRevokedDto)
  revoke(@Param('memberId') memberId: string, @Param('tagId') tagId: string) {
    return this.source.service.revoke(memberId, tagId, this.source.readActorId());
  }
}
@Controller(['api/system/user/members/:memberId/nfc', 'api/system/users/members/:memberId/nfc', 'api/system/system/user/members/:memberId/nfc'])
export class LocalNfcManagementController extends NfcManagementController {
  constructor(source: NfcManagementSource) { super(source); }
}
const providers = [NfcManagementSource, VerifiedCoreSessionGuard, NfcInputPipe,
  NfcNoStoreInterceptor, NfcDatesInterceptor, NfcExceptionFilter, ZodSerializerInterceptor];
@Module({ controllers: [NfcManagementController], providers })
export class NfcManagementModule {}
@Module({ controllers: [LocalNfcManagementController], providers })
export class LocalNfcManagementModule {}
