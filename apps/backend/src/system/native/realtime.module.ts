import { Controller, Get, Post, HttpCode, HttpException, Inject, Module, Query, Req, UseGuards, UseInterceptors, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createZodDto, ZodSerializerDto, ZodSerializerInterceptor, ZodValidationPipe } from 'nestjs-zod';
import { barOpenTabsSnapshotSchema, barOpenTabsDeltaSchema, barOpenTabsDeltaQuerySchema, barRealtimeV2TicketSchema } from '@bonni/core-contracts';
import { barRealtimeProvider } from '../../core/realtime/bar-realtime-provider.js';
import { getVerifiedRequestIdentity, getVerifiedRequestSessionAssurance } from '../../platform/auth/request-identity/request-identity-context.js';
import { VerifiedCoreSessionGuard } from './core-native.module.js';
export class BarOpenTabsSnapshotDto extends createZodDto(barOpenTabsSnapshotSchema) {}
export class BarOpenTabsDeltaDto extends createZodDto(barOpenTabsDeltaSchema) {}
export class BarOpenTabsDeltaQueryDto extends createZodDto(barOpenTabsDeltaQuerySchema) {}
export class BarRealtimeV2TicketDto extends createZodDto(barRealtimeV2TicketSchema) {}
export const BAR_REALTIME_PROVIDER = Symbol('BAR_REALTIME_PROVIDER');
async function result<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); } catch (error) { const failure = error as { statusCode?: number; code?: string }; throw new HttpException({ error: typeof failure.code === 'string' && /^REALTIME_[A-Z0-9_]{1,70}$/.test(failure.code) ? failure.code : 'REALTIME_UNAVAILABLE' }, typeof failure.statusCode === 'number' && [400, 401, 403, 503].includes(failure.statusCode) ? failure.statusCode : 503); }
}
@Controller('api/realtime/stueberl/v2')
@UseGuards(VerifiedCoreSessionGuard)
@UseInterceptors(ZodSerializerInterceptor)
export class BarRealtimeV2Controller {
  constructor(@Inject(BAR_REALTIME_PROVIDER) private readonly realtime: typeof barRealtimeProvider) {}
  @Post('ticket') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(BarRealtimeV2TicketDto)
  ticket(@Req() request: FastifyRequest, @Res({ passthrough: true }) response: FastifyReply) { response.header("Cache-Control", "no-store"); return result(() => this.realtime.issue(getVerifiedRequestIdentity(), getVerifiedRequestSessionAssurance(), request.headers.origin)); }
  @Get('snapshot') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(BarOpenTabsSnapshotDto)
  snapshot(@Res({ passthrough: true }) response: FastifyReply) { response.header("Cache-Control", "no-store"); return result(() => this.realtime.snapshot(getVerifiedRequestIdentity(), getVerifiedRequestSessionAssurance())); }
  @Get('delta') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(BarOpenTabsDeltaDto)
  delta(@Query(new ZodValidationPipe(BarOpenTabsDeltaQueryDto)) query: BarOpenTabsDeltaQueryDto, @Res({ passthrough: true }) response: FastifyReply) { response.header("Cache-Control", "no-store"); return result(() => this.realtime.delta(getVerifiedRequestIdentity(), getVerifiedRequestSessionAssurance(), query)); }
}
@Module({ controllers: [BarRealtimeV2Controller], providers: [{ provide: BAR_REALTIME_PROVIDER, useValue: barRealtimeProvider }, VerifiedCoreSessionGuard, ZodSerializerInterceptor] })
export class RealtimeModule {}
