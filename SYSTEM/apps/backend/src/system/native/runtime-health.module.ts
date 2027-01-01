import { Catch, Controller, Get, Injectable, Module, Res, UseFilters, UseInterceptors, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createZodDto, ZodSerializerDto, ZodSerializerInterceptor } from 'nestjs-zod';
import { runtimeLiveSchema, runtimeReadySchema, runtimeLocalUpdateReadySchema, runtimeUpdateProbeSchema } from '@bonni/core-contracts';
import { getRuntimeLiveStatus, getRuntimeReadyStatus } from '../runtime/runtime.status.js';
import { getRuntimeModuleSummary } from '../../platform/module-manager/loader/index.js';
import { logError } from '../../core/logger/errorLogger.js';
import { safeLogPath } from '../../core/logger/http-log-context.js';

export class RuntimeLiveDto extends createZodDto(runtimeLiveSchema) {}
export class RuntimeReadyDto extends createZodDto(runtimeReadySchema) {}
export class RuntimeLocalUpdateReadyDto extends createZodDto(runtimeLocalUpdateReadySchema) {}
export class RuntimeUpdateProbeDto extends createZodDto(runtimeUpdateProbeSchema) {}

/** Domain state, independent of HTTP and replaceable in gate acceptance tests. */
@Injectable()
export class RuntimeHealthSource {
  live() { return getRuntimeLiveStatus(); }
  ready() { return getRuntimeReadyStatus(); }
  modules() { return getRuntimeModuleSummary(); }
}

@Injectable()
export class RuntimeHealthService {
  constructor(private readonly source: RuntimeHealthSource) {}

  live() { return this.source.live(); }
  ready() { return this.source.ready(); }

  async localUpdateReady() {
    const readiness = await this.source.ready();
    const modules = await this.source.modules();
    const ok = Boolean(readiness.state === 'ready' && readiness.database.ready && modules.counts.error === 0);
    return { ...readiness, ok, modules };
  }

  async updateProbe() {
    const readiness = await this.source.ready();
    const modules = await this.source.modules();
    const runtime = readiness.runtime;
    const imageVersionMatches = !runtime.imageVersion || runtime.imageVersion === runtime.version;
    const ok = Boolean(runtime.updateProbeMode && runtime.slotRole === 'candidate'
      && readiness.state === 'ready' && readiness.database.ready && modules.counts.error === 0 && imageVersionMatches);
    return { ...readiness, ok, probe: {
      enabled: runtime.updateProbeMode, expectedRole: 'candidate' as const, roleMatches: runtime.slotRole === 'candidate',
      imageVersion: runtime.imageVersion, imageVersionMatches, databaseRequired: true as const, modules,
    } };
  }
}

/** Preserve the health consumer's existing error contract without a router facade. */
@Catch()
export class RuntimeHealthExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const context = host.switchToHttp();
    const request = context.getRequest<FastifyRequest>();
    const reply = context.getResponse<FastifyReply>();
    const failure = error as { statusCode?: number; status?: number; code?: string; message?: string; details?: unknown } | null;
    const requested = typeof failure?.statusCode === 'number' ? failure.statusCode : failure?.status;
    const status = typeof requested === 'number' && Number.isInteger(requested) && requested >= 400 && requested <= 599 ? requested : 500;
    logError(error, { module: 'middleware', method: request.method, path: safeLogPath(request.routeOptions.url),
      code: typeof failure?.code === 'string' && /^[A-Z][A-Z0-9_]{2,79}$/.test(failure.code) ? failure.code : undefined });
    if (reply.sent) return;
    reply.header('Cache-Control', 'no-store').status(status).send({
      error: status >= 500 ? 'INTERNAL_SERVER_ERROR' : failure?.code || failure?.message || 'REQUEST_ERROR',
      message: status >= 500 ? 'Unexpected server error' : failure?.message || 'Request failed',
      ...(status < 500 && failure?.details !== undefined ? { details: failure.details } : {}),
    });
  }
}

@Controller('api/health')
@UseInterceptors(ZodSerializerInterceptor)
@UseFilters(RuntimeHealthExceptionFilter)
export class RuntimeHealthController {
  constructor(private readonly health: RuntimeHealthService) {}

  @Get()
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeLiveDto)
  current() { return this.health.live(); }

  @Get('live')
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeLiveDto)
  live() { return this.health.live(); }

  @Get('ready')
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeReadyDto)
  async ready(@Res({ passthrough: true }) reply: FastifyReply) {
    const status = await this.health.ready();
    reply.status(status.ok ? 200 : 503);
    return status;
  }

  @Get('local-update-ready')
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeLocalUpdateReadyDto)
  async localUpdateReady(@Res({ passthrough: true }) reply: FastifyReply) {
    const status = await this.health.localUpdateReady();
    reply.status(status.ok ? 200 : 503);
    return status;
  }

  @Get('update-probe')
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeUpdateProbeDto)
  async updateProbe(@Res({ passthrough: true }) reply: FastifyReply) {
    const status = await this.health.updateProbe();
    reply.status(status.ok ? 200 : 503);
    return status;
  }
}

@Module({ controllers: [RuntimeHealthController], providers: [RuntimeHealthSource, RuntimeHealthService, RuntimeHealthExceptionFilter, ZodSerializerInterceptor] })
export class RuntimeHealthModule {}
