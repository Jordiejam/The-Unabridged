import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuditAction, AuditResource, Permission, type McpAuthorizationPreview, type McpAuthorizationRedirect } from '@bookorbit/types';

import { InteractiveOnly } from '../../../common/decorators/api-key-policy.decorator';
import { Auditable, type AuditRequest } from '../../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../../common/types/request-user';
import { ApproveMcpAuthorizationDto, McpAuthorizationRequestDto } from '../dto/mcp-authorization.dto';
import { MCP_ROUTE } from '../mcp.constants';
import { McpAuthorizationService } from './mcp-authorization.service';

const approved = (request: AuditRequest) => request.body as ApproveMcpAuthorizationDto;

/** What the approval page calls. Each call fetches the app's details from the internet, so both are throttled. */
@Controller(`${MCP_ROUTE}/authorization`)
@InteractiveOnly()
@RequirePermission(Permission.ApiKeys)
@Throttle({ default: { limit: 20, ttl: 60_000 } })
export class McpAuthorizationController {
  constructor(private readonly authorization: McpAuthorizationService) {}

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  preview(@Body() dto: McpAuthorizationRequestDto): Promise<McpAuthorizationPreview> {
    return this.authorization.preview(dto);
  }

  @Post('approve')
  @HttpCode(HttpStatus.OK)
  @Auditable({
    action: AuditAction.McpConnect,
    resource: AuditResource.ApiKey,
    getMeta: (request) => ({
      clientId: approved(request).clientId,
      sharePersonal: approved(request).sharePersonal === true,
      libraryLimited: Boolean(approved(request).libraryIds),
    }),
    description: (request) => `Allowed an app from '${new URL(approved(request).clientId).host}' to read the library through MCP`,
  })
  approve(@CurrentUser() user: RequestUser, @Body() dto: ApproveMcpAuthorizationDto): Promise<McpAuthorizationRedirect> {
    return this.authorization.approve(user, dto);
  }
}
