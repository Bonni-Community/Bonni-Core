import { Controller, Get, Injectable, Module, Res, UseFilters, UseInterceptors } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply } from 'fastify';
import { createZodDto, ZodSerializerDto, ZodSerializerInterceptor } from 'nestjs-zod';
import { runtimeLiveSchema, runtimeReadySchema, runtimeSlotResponseSchema, runtimeFallbackSchema } from '@bonni/core-contracts';
import { getRuntimeLiveStatus, getRuntimeReadyStatus } from '../runtime/runtime.status.js';
import { getSystemRuntimeConfig } from '../runtime/runtime.config.js';
import { getRuntimeJsonFallbackStatus } from '../runtime/runtime-json-fallback.service.js';
import { RuntimeHealthExceptionFilter } from './runtime-health.module.js';

export class RuntimeStatusLiveDto extends createZodDto(runtimeLiveSchema) {}
export class RuntimeStatusReadyDto extends createZodDto(runtimeReadySchema) {}
export class RuntimeStatusSlotDto extends createZodDto(runtimeSlotResponseSchema) {}
export class RuntimeStatusFallbackDto extends createZodDto(runtimeFallbackSchema) {}

/** Existing domain functions remain the state source; HTTP does not own it. */
@Injectable()
export class RuntimeStatusSource {
  live() { return getRuntimeLiveStatus(); }
  ready() { return getRuntimeReadyStatus(); }
  slot() { return getSystemRuntimeConfig(); }
  fallback() { return getRuntimeJsonFallbackStatus(); }
}

@Injectable()
export class RuntimeStatusService {
  constructor(private readonly source: RuntimeStatusSource) {}
  live() { return this.source.live(); }
  ready() { return this.source.ready(); }
  fallback() { return this.source.fallback(); }
  slot() {
    const runtime = this.source.slot();
    // The former JSON response serialized this Date to the same ISO string.
    return { ok: true as const, runtime: { ...runtime, startedAt: runtime.startedAt.toISOString() } };
  }
}

@Controller('api/runtime')
@UseInterceptors(ZodSerializerInterceptor)
@UseFilters(RuntimeHealthExceptionFilter)
export class RuntimeStatusController {
  constructor(private readonly status: RuntimeStatusService) {}
  @Get()
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeStatusLiveDto)
  live() { return this.status.live(); }

  @Get('slot')
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeStatusSlotDto)
  slot() { return this.status.slot(); }

  @Get('ready')
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeStatusReadyDto)
  async ready(@Res({ passthrough: true }) reply: FastifyReply) {
    const status = await this.status.ready(); reply.status(status.ok ? 200 : 503); return status;
  }

  @Get('notlauf')
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeStatusFallbackDto)
  async fallback(@Res({ passthrough: true }) reply: FastifyReply) {
    const status = await this.status.fallback(); reply.status(status.ok ? 200 : 503); return status;
  }
}

/** These are the two existing aliases, not an additional router forwarding path. */
@Controller('api/system/runtime')
@UseInterceptors(ZodSerializerInterceptor)
@UseFilters(RuntimeHealthExceptionFilter)
export class SystemRuntimeStatusController {
  constructor(private readonly status: RuntimeStatusService) {}
  @Get()
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeStatusLiveDto)
  live() { return this.status.live(); }

  @Get('ready')
  @RouteConfig({ bonniNative: true })
  @ZodSerializerDto(RuntimeStatusReadyDto)
  async ready(@Res({ passthrough: true }) reply: FastifyReply) {
    const status = await this.status.ready(); reply.status(status.ok ? 200 : 503); return status;
  }
}

@Module({ controllers: [RuntimeStatusController, SystemRuntimeStatusController],
  providers: [RuntimeStatusSource, RuntimeStatusService, RuntimeHealthExceptionFilter, ZodSerializerInterceptor] })
export class RuntimeStatusModule {}
