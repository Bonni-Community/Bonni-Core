import { BadRequestException, CanActivate, Controller, ExecutionContext, Get, HttpCode, HttpException, Injectable, Module, Param, Post, Query, Req, Res, UnauthorizedException, UseGuards, UseInterceptors, type ArgumentMetadata } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createZodDto, ZodSerializerDto, ZodSerializerInterceptor, ZodValidationException, ZodValidationPipe } from 'nestjs-zod';
import { CORE_CAPABILITIES, CORE_X_VERSION, capabilityListSchema, capabilityQuerySchema, coreInfoSchema, createOpenApiDocument, realtimeTicketSchema } from '@bonni/core-contracts';
import { getVerifiedRequestIdentity, getVerifiedRequestSessionAssurance } from '../../platform/auth/request-identity/request-identity-context.js';
import { barRealtime } from '../../core/realtime/bar-realtime.js';
import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export class CoreInfoDto extends createZodDto(coreInfoSchema) {}
export class CapabilityQueryDto extends createZodDto(capabilityQuerySchema) {}
export class CapabilityListDto extends createZodDto(capabilityListSchema) {}
export class RealtimeTicketDto extends createZodDto(realtimeTicketSchema) {}

@Injectable()
export class VerifiedCoreSessionGuard implements CanActivate {
  canActivate(_context: ExecutionContext) {
    // The shared ingress verifies the token against live account/session data.
    // Never infer identity from a request body, query field, or caller's role header.
    const identity = getVerifiedRequestIdentity(), session = getVerifiedRequestSessionAssurance();
    if (!identity || !session || identity.accountId !== session.accountId || identity.credentialRevision !== session.credentialRevision) {
      throw new UnauthorizedException({ error: 'UNAUTHORIZED' });
    }
    return true;
  }
}

@Injectable()
class CapabilityQueryPipe extends ZodValidationPipe {
  override transform(value: unknown, metadata: ArgumentMetadata) {
    try { return super.transform(value, metadata); }
    catch (error) {
      if (error instanceof ZodValidationException) throw new BadRequestException({ error: 'CAPABILITY_QUERY_INVALID' });
      throw error;
    }
  }
}

@Injectable()
export class CoreMetadataService {
  info() {
    return { product: 'Bonni Core' as const, branch: 'x' as const, version: CORE_X_VERSION,
      language: 'TypeScript' as const, framework: 'NestJS' as const, httpAdapter: 'Fastify' as const,
      stage: 'ported' as const, featureParity: false as const, verificationStatus: 'baseline-tested' as const };
  }
  capabilities(query: CapabilityQueryDto) { return { items: CORE_CAPABILITIES.filter(item => query.state === undefined || item.state === query.state) }; }
}

@Controller('api/core')
@UseInterceptors(ZodSerializerInterceptor)
export class CoreMetadataController {
  constructor(private readonly metadata: CoreMetadataService) {}

  @Get()
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(CoreInfoDto)
  info(): CoreInfoDto { return this.metadata.info(); }

  @Get('capabilities')
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(CapabilityListDto)
  capabilities(@Query(CapabilityQueryPipe) query: CapabilityQueryDto): CapabilityListDto { return this.metadata.capabilities(query); }
}

@Controller('api/realtime/stueberl')
@UseGuards(VerifiedCoreSessionGuard)
@UseInterceptors(ZodSerializerInterceptor)
export class BarRealtimeController {
  @Post('ticket')
  @HttpCode(200)
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RealtimeTicketDto)
  ticket(@Req() request: FastifyRequest): RealtimeTicketDto {
    try { return barRealtime.issueAuthorized(getVerifiedRequestIdentity(), request.headers.origin); }
    catch (error) {
      const failure = error as { statusCode?: number; message?: string };
      throw new HttpException({ error: failure.message || 'REALTIME_UNAVAILABLE' }, failure.statusCode || 503);
    }
  }
}

const assets = dirname(createRequire(import.meta.url).resolve('swagger-ui-dist/package.json'));
@Controller('api/contracts')
export class ContractsDocumentationController {
  @Get('openapi.json')
  @RouteConfig({ bonniNative: true })
  @UseGuards(VerifiedCoreSessionGuard)
  specification(@Res() response: FastifyReply) {
    return response.header('Cache-Control', 'no-store').send(createOpenApiDocument(CORE_X_VERSION));
  }

  // The viewer is static, contains no private specification or credentials and
  // reuses the already signed-in host session for this same-origin spec only.
  @Get('docs')
  @RouteConfig({ bonniNative: true })
  viewer(@Res() response: FastifyReply) {
    return response.type('text/html').send('<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Bonni API</title><link rel="stylesheet" href="/api/contracts/docs/swagger-ui.css"></head><body><div id="swagger-ui"></div><script src="/api/contracts/docs/swagger-ui-bundle.js"></script><script src="/api/contracts/docs/init.js"></script></body></html>');
  }

  @Get('docs/:file')
  @RouteConfig({ bonniNative: true })
  asset(@Param('file') file: string, @Res() response: FastifyReply) {
    if (file === 'init.js') return response.type('application/javascript').send('SwaggerUIBundle({url:"/api/contracts/openapi.json",dom_id:"#swagger-ui",supportedSubmitMethods:[],persistAuthorization:false,requestInterceptor:function(request){var u=new URL(request.url,location.href);if(u.origin===location.origin&&u.pathname==="/api/contracts/openapi.json"){var t=localStorage.getItem("token");if(t)request.headers.Authorization="Bearer "+t;}return request;}});');
    if (!['swagger-ui.css', 'swagger-ui-bundle.js'].includes(file)) throw new HttpException({ error: 'NOT_FOUND' }, 404);
    return response.type(file.endsWith('.css') ? 'text/css' : 'application/javascript').send(createReadStream(join(assets, file)));
  }
}

@Module({ controllers: [CoreMetadataController, BarRealtimeController, ContractsDocumentationController],
  providers: [CoreMetadataService, VerifiedCoreSessionGuard, CapabilityQueryPipe, ZodSerializerInterceptor] })
export class CoreNativeModule {}
