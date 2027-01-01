import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, ParseUUIDPipe, Post } from '@nestjs/common';
import { AuditAction, AuditResource, Permission } from '@bookorbit/types';

import { Auditable } from '../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { AudiobookConversionService } from './audiobook-conversion.service';
import { StartAudiobookConversionDto } from './dto/start-audiobook-conversion.dto';

@Controller('books/:bookId/audiobook-conversion')
export class AudiobookConversionController {
  constructor(private readonly service: AudiobookConversionService) {}

  @Get()
  @RequirePermission(Permission.LibraryEditMetadata)
  state(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.state(bookId, user);
  }

  @Get('preview')
  @RequirePermission(Permission.LibraryEditMetadata)
  preview(@Param('bookId', ParseIntPipe) bookId: number, @CurrentUser() user: RequestUser) {
    return this.service.preview(bookId, user);
  }

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermission(Permission.LibraryEditMetadata)
  @Auditable({
    action: AuditAction.BookWriteAndRename,
    resource: AuditResource.Book,
    getResourceId: (req) => parseInt(req.params['bookId'] as string, 10),
    description: (req) => `Queued conversion to M4B for book #${req.params['bookId']}`,
  })
  start(@Param('bookId', ParseIntPipe) bookId: number, @Body() dto: StartAudiobookConversionDto, @CurrentUser() user: RequestUser) {
    return this.service.start(bookId, dto, user);
  }

  @Delete(':jobId')
  @RequirePermission(Permission.LibraryEditMetadata)
  cancel(@Param('bookId', ParseIntPipe) bookId: number, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser() user: RequestUser) {
    return this.service.cancel(bookId, jobId, user);
  }

  @Post(':jobId/restore')
  @HttpCode(HttpStatus.OK)
  @RequirePermission(Permission.LibraryEditMetadata)
  @Auditable({
    action: AuditAction.BookWriteAndRename,
    resource: AuditResource.Book,
    getResourceId: (req) => parseInt(req.params['bookId'] as string, 10),
    description: (req) => `Restored the original audio files of book #${req.params['bookId']}`,
  })
  restore(@Param('bookId', ParseIntPipe) bookId: number, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser() user: RequestUser) {
    return this.service.restore(bookId, jobId, user);
  }

  @Delete(':jobId/originals')
  @RequirePermission(Permission.LibraryDeleteBooks)
  @Auditable({
    action: AuditAction.BookWriteAndRename,
    resource: AuditResource.Book,
    getResourceId: (req) => parseInt(req.params['bookId'] as string, 10),
    description: (req) => `Deleted the kept original audio files of book #${req.params['bookId']}`,
  })
  deleteOriginals(@Param('bookId', ParseIntPipe) bookId: number, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser() user: RequestUser) {
    return this.service.deleteOriginals(bookId, jobId, user);
  }
}
