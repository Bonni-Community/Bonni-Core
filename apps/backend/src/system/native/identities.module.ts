import { Body, Catch, Controller, Get, Headers, HttpCode, Injectable, Module, Param, Post, Query,
  UnauthorizedException, UseFilters, UseGuards, UseInterceptors, type ArgumentMetadata, type ArgumentsHost,
  type CallHandler, type ExecutionContext, type ExceptionFilter, type NestInterceptor } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply } from 'fastify';
import { defer, lastValueFrom, map } from 'rxjs';
import { createZodDto, ZodSerializerDto, ZodSerializerInterceptor, ZodValidationException, ZodValidationPipe } from 'nestjs-zod';
import { identityCreateSchema, identityIssueCodeSchema, identityIdentifySchema, identityEmptyInputSchema,
  identityCreateHeadersSchema, identityListQuerySchema, identityReferenceSchema, identityListResponseSchema,
  identityCodeListSchema, identityCodeDisplaySchema, identityIdentificationSchema, identityRevokedSchema } from '@bonni/core-contracts';
import { identityService } from '../../platform/security/identities/index.js';
import { IdentityError, type IdentityActor, type IdentityService } from '../../platform/security/identities/service.js';
import { getVerifiedRequestIdentity } from '../../platform/auth/request-identity/request-identity-context.js';
import { withErasureWriteLock } from '../../platform/auth/users/erasure-write-barrier.js';
import { VerifiedCoreSessionGuard } from './core-native.module.js';
import { logError } from '../../core/logger/errorLogger.js';

export class IdentityCreateDto extends createZodDto(identityCreateSchema) {}
export class IdentityIssueCodeDto extends createZodDto(identityIssueCodeSchema) {}
export class IdentityIdentifyDto extends createZodDto(identityIdentifySchema) {}
export class IdentityEmptyInputDto extends createZodDto(identityEmptyInputSchema) {}
export class IdentityListQueryDto extends createZodDto(identityListQuerySchema) {}
export class IdentityReferenceDto extends createZodDto(identityReferenceSchema) {}
export class IdentityListDto extends createZodDto(identityListResponseSchema) {}
export class IdentityCodeListDto extends createZodDto(identityCodeListSchema) {}
export class IdentityCodeDisplayDto extends createZodDto(identityCodeDisplaySchema) {}
export class IdentityIdentificationDto extends createZodDto(identityIdentificationSchema) {}
export class IdentityRevokedDto extends createZodDto(identityRevokedSchema) {}

@Injectable()
export class IdentityManagementSource {
  // The actual service also owns the existing manifest-bound app runtime port.
  service: IdentityService = identityService;
  readActor(): IdentityActor {
    const actor = getVerifiedRequestIdentity();
    if (!actor) throw new IdentityError('IDENTITY_UNAUTHENTICATED', 401);
    return actor;
  }
  withWrite<T>(work: () => Promise<T>): Promise<T> { return withErasureWriteLock(work); }
}
@Injectable()
export class IdentityInputPipe extends ZodValidationPipe {
  override transform(value: unknown, metadata: ArgumentMetadata) {
    try { return super.transform(value, metadata); }
    catch (error) {
      if (error instanceof ZodValidationException) throw new IdentityError('IDENTITY_INPUT_INVALID');
      throw error;
    }
  }
}
@Injectable()
export class IdentityNoStoreInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    context.switchToHttp().getResponse<FastifyReply>().header('Cache-Control', 'no-store').header('Pragma', 'no-cache');
    return next.handle();
  }
}
@Injectable()
export class IdentityWriteInterceptor implements NestInterceptor {
  constructor(private readonly source: IdentityManagementSource) {}
  intercept(_context: ExecutionContext, next: CallHandler) {
    // Subscribe inside the existing lock/ALS scope, before pipes and service.
    // A Promise created outside the scope would not preserve the write fence.
    return defer(() => this.source.withWrite(() => lastValueFrom(next.handle())));
  }
}
function datesAtJsonBoundary(value: unknown, depth = 0): unknown {
  if (depth > 20) throw new Error('IDENTITY_RESPONSE_INVALID');
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(child => datesAtJsonBoundary(child, depth + 1));
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    // Keep every key: a mistakenly returned private field must fail strict
    // response validation, rather than silently disappearing from the proof.
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, datesAtJsonBoundary(child, depth + 1)]));
  }
  return value;
}
@Injectable()
export class IdentityDatesInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler) { return next.handle().pipe(map(value => datesAtJsonBoundary(value))); }
}
@Catch()
@Injectable()
export class IdentityExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    if (reply.sent) return;
    reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache');
    if (error instanceof UnauthorizedException) { reply.status(error.getStatus()).send(error.getResponse()); return; }
    const known = error instanceof IdentityError;
    const erased = Boolean(error && typeof error === 'object' && Reflect.get(error, 'code') === 'ERASURE_SUBJECT_FROZEN');
    if (!known && !erased) {
      try { logError(new Error('IDENTITY_SERVICE_UNAVAILABLE'), { module: 'identities', code: 'IDENTITY_SERVICE_UNAVAILABLE' }); } catch { /* Safe response remains available. */ }
    }
    reply.status(known ? error.statusCode : erased ? 423 : 503).send({ code: known ? error.code : erased ? 'ERASURE_SUBJECT_FROZEN' : 'IDENTITY_SERVICE_UNAVAILABLE' });
  }
}

// The nested System alias existed behind an additional SYSTEM_ADMIN ingress.
@Controller(['api/system/user/identities', 'api/system/system/user/identities'])
@UseGuards(VerifiedCoreSessionGuard)
@UseFilters(IdentityExceptionFilter)
@UseInterceptors(IdentityNoStoreInterceptor, ZodSerializerInterceptor, IdentityDatesInterceptor)
export class IdentitiesController {
  constructor(private readonly source: IdentityManagementSource) {}
  @Get() @RouteConfig({ bonniNative: true }) @ZodSerializerDto(IdentityListDto)
  list(@Query() input: IdentityListQueryDto) {
    // Preserve service-owned query errors, repeated-value handling, and ignored
    // extra fields. In particular an invalid after is IDENTITY_ID_INVALID.
    return this.source.service.listPeople({ ...(input.q === undefined ? {} : { query: input.q }), ...(input.after === undefined ? {} : { after: input.after }) }, this.source.readActor());
  }
  @Post() @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(IdentityReferenceDto)
  @UseInterceptors(IdentityWriteInterceptor)
  create(@Body(IdentityInputPipe) input: IdentityCreateDto, @Headers('idempotency-key') operationId: unknown) {
    const actor = this.source.readActor();
    const headers = identityCreateHeadersSchema.safeParse({ 'Idempotency-Key': operationId });
    if (!headers.success) throw new IdentityError('IDENTITY_INPUT_INVALID');
    return this.source.service.createPerson(input, actor, headers.data['Idempotency-Key']);
  }
  @Post('identify') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(IdentityIdentificationDto)
  @UseInterceptors(IdentityWriteInterceptor)
  identify(@Body(IdentityInputPipe) input: IdentityIdentifyDto) { return this.source.service.identify(input.code, this.source.readActor()); }
  @Get(':identityId') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(IdentityReferenceDto)
  read(@Param('identityId') identityId: string) { return this.source.service.get(identityId, this.source.readActor()); }
  @Get(':identityId/codes') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(IdentityCodeListDto)
  codes(@Param('identityId') identityId: string) { return this.source.service.listCodes(identityId, this.source.readActor()); }
  @Post(':identityId/codes') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(IdentityCodeDisplayDto)
  @UseInterceptors(IdentityWriteInterceptor)
  issueCode(@Param('identityId') identityId: string, @Body(IdentityInputPipe) input: IdentityIssueCodeDto) { return this.source.service.issueCode(identityId, input, this.source.readActor()); }
  @Post(':identityId/codes/:codeId/display') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(IdentityCodeDisplayDto)
  @UseInterceptors(IdentityWriteInterceptor)
  displayCode(@Param('identityId') identityId: string, @Param('codeId') codeId: string, @Body(IdentityInputPipe) _input: IdentityEmptyInputDto) { return this.source.service.displayCode(identityId, codeId, this.source.readActor()); }
  @Post(':identityId/codes/:codeId/revoke') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(IdentityRevokedDto)
  @UseInterceptors(IdentityWriteInterceptor)
  revokeCode(@Param('identityId') identityId: string, @Param('codeId') codeId: string, @Body(IdentityInputPipe) _input: IdentityEmptyInputDto) { return this.source.service.revokeCode(identityId, codeId, this.source.readActor()); }
}
// Local/Emergency also mounted the shared user router at the plural alias.
// Inherit the actual native methods; do not recreate or forward a legacy router.
@Controller(['api/system/user/identities', 'api/system/users/identities', 'api/system/system/user/identities'])
export class LocalIdentitiesController extends IdentitiesController {
  constructor(source: IdentityManagementSource) { super(source); }
}
@Module({ controllers: [IdentitiesController], providers: [IdentityManagementSource, VerifiedCoreSessionGuard, IdentityInputPipe,
  IdentityNoStoreInterceptor, IdentityWriteInterceptor, IdentityDatesInterceptor, IdentityExceptionFilter, ZodSerializerInterceptor] })
export class IdentitiesModule {}
@Module({ controllers: [LocalIdentitiesController], providers: [IdentityManagementSource, VerifiedCoreSessionGuard, IdentityInputPipe,
  IdentityNoStoreInterceptor, IdentityWriteInterceptor, IdentityDatesInterceptor, IdentityExceptionFilter, ZodSerializerInterceptor] })
export class LocalIdentitiesModule {}
