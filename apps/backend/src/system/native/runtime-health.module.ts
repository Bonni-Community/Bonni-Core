import { Controller, Get, Injectable, Module, UseInterceptors } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import { createZodDto, ZodSerializerDto, ZodSerializerInterceptor } from 'nestjs-zod';
import { runtimeLiveSchema } from '@bonni/core-contracts';
import { getRuntimeLiveStatus } from '../runtime/runtime.status.js';

export class RuntimeLiveDto extends createZodDto(runtimeLiveSchema) {}

@Injectable()
export class RuntimeHealthService {
  live() { return getRuntimeLiveStatus(); }
}

@Controller('api/health')
@UseInterceptors(ZodSerializerInterceptor)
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
}

@Module({ controllers: [RuntimeHealthController], providers: [RuntimeHealthService, ZodSerializerInterceptor] })
export class RuntimeHealthModule {}
