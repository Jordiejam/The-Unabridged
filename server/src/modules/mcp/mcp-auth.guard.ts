import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { presentedApiKey } from '../../common/guards/jwt-auth.guard';
import type { RequestUser } from '../../common/types/request-user';
import { isPublicDemoVisitor } from '../../common/utils/public-demo';
import { authConfig } from '../../config/config';
import { ApiKeyAuthenticator } from '../api-key/api-key.authenticator';
import { McpSettingsService } from './mcp-settings.service';
import { bearerToken } from './mcp-bearer';
import { McpTokenService } from './oauth/mcp-token.service';

type McpHttpRequest = FastifyRequest & { user?: RequestUser };

/**
 * The MCP server's own door. It takes only MCP keys and connected apps, never a session or an
 * ordinary API key, and answers a refusal the way OAuth clients need to start signing in.
 */
@Injectable()
export class McpAuthGuard implements CanActivate {
  constructor(
    private readonly settings: McpSettingsService,
    private readonly apiKeys: ApiKeyAuthenticator,
    private readonly tokens: McpTokenService,
    @Inject(authConfig.KEY) private readonly auth: Pick<ConfigType<typeof authConfig>, 'publicDemo'>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<McpHttpRequest>();
    await this.settings.assertEnabled();
    this.assertSameOrigin(request);

    try {
      const user = await this.authenticate(request);
      if (isPublicDemoVisitor(this.auth, user)) throw new ForbiddenException('Not available in the public demo');
      request.user = user;
      return true;
    } catch (err) {
      if (err instanceof UnauthorizedException) {
        const invalid = request.headers.authorization === undefined ? '' : 'error="invalid_token", ';
        http.getResponse<FastifyReply>().header('WWW-Authenticate', `Bearer ${invalid}resource_metadata="${this.settings.resourceMetadataUrl}"`);
      }
      throw err;
    }
  }

  private authenticate(request: McpHttpRequest): Promise<RequestUser> {
    const address = request.ip ?? null;
    const key = presentedApiKey(request.headers);
    if (key.kind === 'conflict') throw new UnauthorizedException('Conflicting credentials');
    if (key.kind === 'key') return this.apiKeys.authenticate(key.token, address, 'mcp');
    const token = bearerToken(request.headers);
    if (!token) throw new UnauthorizedException('An MCP key or a connected app is needed');
    return this.apiKeys.authenticateConnection(address, () => this.tokens.findAccess(token));
  }

  /** A browser page on another site is never a client of this server. The protocol asks for this check. */
  private assertSameOrigin(request: McpHttpRequest): void {
    const origin = request.headers.origin;
    if (origin !== undefined && (this.settings.issuerOrigin === null || origin !== this.settings.issuerOrigin)) {
      throw new ForbiddenException('Origin not allowed');
    }
  }
}
