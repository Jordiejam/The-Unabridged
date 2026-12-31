import { Body, Controller, Get, HttpStatus, OnModuleDestroy, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuditAction, AuditResource, Permission, type McpSettings } from '@bookorbit/types';

import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { Auditable } from '../../common/decorators/auditable.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { UpdateMcpSettingsDto } from './dto/mcp-settings.dto';
import { McpAuthGuard } from './mcp-auth.guard';
import { mcpRateLimitTracker } from './mcp-bearer';
import { McpServerFactory } from './mcp-server.factory';
import { McpSettingsService } from './mcp-settings.service';
import { MCP_REQUESTS_PER_MINUTE, MCP_ROUTE } from './mcp.constants';

const PER_CREDENTIAL = { default: { limit: MCP_REQUESTS_PER_MINUTE, ttl: 60_000, getTracker: mcpRateLimitTracker } };

@Controller(MCP_ROUTE)
export class McpController implements OnModuleDestroy {
  /** Every answer is complete when it is sent, so nothing stays open that could outlive a revoked key. */
  private readonly handler = createMcpHandler((context) => this.servers.create(context.authInfo?.extra?.user as RequestUser), {
    responseMode: 'json',
    maxSubscriptions: 0,
    onerror: () => undefined,
  });

  constructor(
    private readonly servers: McpServerFactory,
    private readonly settings: McpSettingsService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.handler.close();
  }

  /** `@Public()` only skips the session guard: `McpAuthGuard` decides who may call. */
  @Post()
  @Public()
  @UseGuards(McpAuthGuard)
  @Throttle(PER_CREDENTIAL)
  async call(@CurrentUser() user: RequestUser, @Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (typeof value === 'string' && name !== 'authorization' && name !== 'x-api-key') headers.set(name, value);
    }
    const response = await this.handler.fetch(new Request(this.settings.url, { method: 'POST', headers }), {
      parsedBody: request.body,
      authInfo: { token: '', clientId: '', scopes: [], extra: { user } },
    });
    response.headers.forEach((value, name) => void reply.header(name, value));
    await reply
      .status(response.status)
      .header('Cache-Control', 'no-store')
      .send(await response.text());
  }

  /** Clients ask for a stream here and carry on without one when it is refused. */
  @Get()
  @Public()
  @UseGuards(McpAuthGuard)
  @Throttle(PER_CREDENTIAL)
  stream(@Res() reply: FastifyReply): void {
    void reply.status(HttpStatus.METHOD_NOT_ALLOWED).header('Allow', 'POST').send();
  }

  @Get('settings')
  getSettings(): Promise<McpSettings> {
    return this.settings.get();
  }

  @Put('settings')
  @InteractiveOnly()
  @RequirePermission(Permission.ManageAppSettings)
  @Auditable({
    action: AuditAction.AppSettingsUpdate,
    resource: AuditResource.AppSettings,
    getMeta: (_req, body) => ({ enabled: (body as McpSettings).enabled }),
    description: (_req, body) => `Turned the MCP server ${(body as McpSettings).enabled ? 'on' : 'off'}`,
  })
  updateSettings(@Body() dto: UpdateMcpSettingsDto): Promise<McpSettings> {
    return this.settings.update(dto.enabled);
  }
}
