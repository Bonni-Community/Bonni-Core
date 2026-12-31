import { Body, Catch, Controller, Delete, Get, HttpCode, Injectable, Module, Param, Post, Put, Query,
  UnauthorizedException, UseFilters, UseGuards, UseInterceptors, type ArgumentMetadata, type ArgumentsHost, type CallHandler,
  type ExecutionContext, type ExceptionFilter, type NestInterceptor, type CanActivate } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply } from 'fastify';
import { createZodDto, ZodSerializerDto, ZodSerializerInterceptor, ZodValidationException, ZodValidationPipe } from 'nestjs-zod';
import { contactIdSchema, contactInputSchema, groupSchema, contactCsvSchema, contactListQuerySchema, contactTemplateUpdateEnvelopeSchema, contactDeleteInputSchema, contactImportPeopleInputSchema, contactGroupsResponseSchema, contactGroupResponseSchema, contactListResponseSchema, contactDetailSchema, contactDeletionInfoSchema, contactDeletedSchema, contactPeopleImportedSchema, contactCsvPreviewSchema, contactCsvImportedSchema } from '@bonni/core-contracts';
import { contactsService, ContactsService } from '../../core/modules/organization/contacts/index.js';
import { ContactsError, parseInput } from '../../core/modules/organization/contacts/contracts.js';
import { ContactCsvError } from '../../core/modules/organization/contacts/csv.js';
import { assertContactsAccess } from '../../core/modules/organization/contacts/access.js';
import { VerifiedCoreSessionGuard } from './core-native.module.js';
import { logError } from '../../core/logger/errorLogger.js';

export class ContactInputDto extends createZodDto(contactInputSchema) {}
export class ContactGroupInputDto extends createZodDto(groupSchema) {}
export class ContactCsvInputDto extends createZodDto(contactCsvSchema) {}
export class ContactListQueryDto extends createZodDto(contactListQuerySchema) {}
export class ContactTemplateInputDto extends createZodDto(contactTemplateUpdateEnvelopeSchema) {}
export class ContactDeleteInputDto extends createZodDto(contactDeleteInputSchema) {}
export class ContactImportPeopleInputDto extends createZodDto(contactImportPeopleInputSchema) {}
export class ContactGroupsDto extends createZodDto(contactGroupsResponseSchema) {}
export class ContactGroupDto extends createZodDto(contactGroupResponseSchema) {}
export class ContactListDto extends createZodDto(contactListResponseSchema) {}
export class ContactDetailDto extends createZodDto(contactDetailSchema) {}
export class ContactDeletionInfoDto extends createZodDto(contactDeletionInfoSchema) {}
export class ContactDeletedDto extends createZodDto(contactDeletedSchema) {}
export class ContactPeopleImportedDto extends createZodDto(contactPeopleImportedSchema) {}
export class ContactCsvPreviewDto extends createZodDto(contactCsvPreviewSchema) {}
export class ContactCsvImportedDto extends createZodDto(contactCsvImportedSchema) {}

@Injectable()
export class ContactsInputPipe extends ZodValidationPipe {
  override transform(value: unknown, metadata: ArgumentMetadata) {
    try { return super.transform(value, metadata); }
    catch (error) {
      if (error instanceof ZodValidationException) throw new ContactsError('CONTACTS_PAYLOAD_INVALID');
      throw error;
    }
  }
}
// Preserve authorization-before-validation for creation and CSV operations.
@Injectable()
export class ContactsWriteInputPipe extends ContactsInputPipe {
  override transform(value: unknown, metadata: ArgumentMetadata) {
    assertContactsAccess('write'); return super.transform(value, metadata);
  }
}
@Injectable()
export class ContactIdPipe { transform(value: unknown) { return parseInput(contactIdSchema, value); } }
@Injectable()
export class ContactsUpdateIdGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    parseInput(contactIdSchema, context.switchToHttp().getRequest<{ params: { id?: unknown } }>().params.id); return true;
  }
}
@Injectable()
export class ContactsNoStoreInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    context.switchToHttp().getResponse<FastifyReply>().header('Cache-Control', 'no-store'); return next.handle();
  }
}
@Catch()
@Injectable()
export class ContactsExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const reply = host.switchToHttp().getResponse<FastifyReply>();
    if (reply.sent) return;
    if (error instanceof UnauthorizedException) {
      reply.header('Cache-Control', 'no-store').status(error.getStatus()).send(error.getResponse()); return;
    }
    const known = error instanceof ContactsError || error instanceof ContactCsvError;
    if (!known) {
      try { logError(new Error('CONTACTS_UNAVAILABLE'), { module: 'contacts', code: 'CONTACTS_UNAVAILABLE' }); } catch { /* Response remains safe. */ }
    }
    reply.header('Cache-Control', 'no-store').status(error instanceof ContactsError ? error.statusCode : error instanceof ContactCsvError ? 400 : 503)
      .send({ code: known ? error.code : 'CONTACTS_UNAVAILABLE' });
  }
}

@Controller('api/contacts')
@UseGuards(VerifiedCoreSessionGuard)
@UseFilters(ContactsExceptionFilter)
@UseInterceptors(ContactsNoStoreInterceptor, ZodSerializerInterceptor)
export class ContactsController {
  constructor(private readonly contacts: ContactsService) {}
  @Get('groups') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactGroupsDto)
  groups() { return this.contacts.groups(); }
  @Post('groups') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactGroupDto)
  createGroup(@Body(ContactsWriteInputPipe) input: ContactGroupInputDto) { return this.contacts.createGroup(input); }
  @Put('groups/:id/template') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactGroupDto)
  updateTemplate(@Param('id', ContactIdPipe) id: string, @Body(ContactsInputPipe) input: ContactTemplateInputDto) {
    return this.contacts.updateTemplate(id, input.expectedRevision, input.fields);
  }
  @Post('csv/preview') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactCsvPreviewDto)
  previewCsv(@Body(ContactsWriteInputPipe) input: ContactCsvInputDto) { return this.contacts.previewCsv(input); }
  @Post('csv/import') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactCsvImportedDto)
  importCsv(@Body(ContactsWriteInputPipe) input: ContactCsvInputDto) { return this.contacts.importCsv(input); }
  @Post('import-people') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactPeopleImportedDto)
  importPeople(@Body(ContactsInputPipe) input: ContactImportPeopleInputDto) { return this.contacts.importPeople(input.cursor); }
  @Get() @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactListDto)
  list(@Query(ContactsInputPipe) input: ContactListQueryDto) { return this.contacts.list(input); }
  @Post() @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactDetailDto)
  create(@Body(ContactsWriteInputPipe) input: ContactInputDto) { return this.contacts.save(null, input); }
  @Get(':id') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactDetailDto)
  read(@Param('id', ContactIdPipe) id: string) { return this.contacts.read(id); }
  @Put(':id') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactDetailDto)
  @UseGuards(ContactsUpdateIdGuard)
  update(@Param('id', ContactIdPipe) id: string, @Body(ContactsWriteInputPipe) input: ContactInputDto) { return this.contacts.save(id, input); }
  @Get(':id/deletion') @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactDeletionInfoDto)
  deletionInfo(@Param('id', ContactIdPipe) id: string) { return this.contacts.deletionInfo(id); }
  @Delete(':id') @HttpCode(200) @RouteConfig({ bonniNative: true }) @ZodSerializerDto(ContactDeletedDto)
  remove(@Param('id', ContactIdPipe) id: string, @Body(ContactsInputPipe) input: ContactDeleteInputDto) {
    return this.contacts.remove(id, input.expectedRevision, input.expectedGroupRevision);
  }
}

@Module({ controllers: [ContactsController], providers: [
  // Inject the actual domain service shared by the existing module port.
  // No request/response facade or functional-router dispatch remains here.
  { provide: ContactsService, useFactory: () => contactsService }, VerifiedCoreSessionGuard,
  ContactsInputPipe, ContactsWriteInputPipe, ContactIdPipe, ContactsUpdateIdGuard, ContactsNoStoreInterceptor, ContactsExceptionFilter, ZodSerializerInterceptor,
] })
export class ContactsModule {}
