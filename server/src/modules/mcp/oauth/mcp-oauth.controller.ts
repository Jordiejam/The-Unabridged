import { Controller, Get, Header, HttpCode, HttpStatus, NotFoundException, Post, Req, UseFilters } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PRODUCT_IDENTITY } from '@bookorbit/types';

import { Public } from '../../../common/decorators/public.decorator';
import { McpSettingsService } from '../mcp-settings.service';
import { AUTHORIZATION_SERVER_METADATA_ROUTE, MCP_API_PATH, MCP_ROUTE, PROTECTED_RESOURCE_METADATA_ROUTE } from '../mcp.constants';
import { McpOauthError, McpOauthExceptionFilter } from './mcp-oauth.error';
import { MCP_SCOPE, McpTokenService, type TokenResponse } from './mcp-token.service';

const field = z.string().min(1).max(2_000);
const codeGrant = z.object({ code: field, client_id: field, redirect_uri: field, code_verifier: z.string().regex(/^[A-Za-z0-9\-._~]{43,128}$/) });
const refreshGrant = z.object({ refresh_token: field, client_id: field });
const tokenBody = z.object({ grant_type: field, resource: field.optional() });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))].join(', ');
  throw new McpOauthError('invalid_request', `Missing or invalid: ${fields || 'body'}`);
}

/** Tells an app how to sign in. Public by design, and gone while the MCP server is off. */
@Controller()
@Public()
export class McpDiscoveryController {
  constructor(private readonly settings: McpSettingsService) {}

  @Get([PROTECTED_RESOURCE_METADATA_ROUTE, `${PROTECTED_RESOURCE_METADATA_ROUTE}${MCP_API_PATH}`])
  async protectedResource() {
    await this.assertVisible();
    return {
      resource: this.settings.url,
      resource_name: PRODUCT_IDENTITY.name,
      authorization_servers: [this.settings.issuer],
      bearer_methods_supported: ['header'],
      scopes_supported: [MCP_SCOPE],
    };
  }

  @Get(AUTHORIZATION_SERVER_METADATA_ROUTE)
  async authorizationServer() {
    await this.assertVisible();
    return {
      issuer: this.settings.issuer,
      authorization_endpoint: this.settings.consentUrl,
      token_endpoint: `${this.settings.url}/oauth/token`,
      revocation_endpoint: `${this.settings.url}/oauth/revoke`,
      scopes_supported: [MCP_SCOPE],
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
  }

  private async assertVisible(): Promise<void> {
    if (!(await this.settings.get()).enabled) throw new NotFoundException();
  }
}

/** Bodies are read by hand: apps send extra fields, which the global validation would refuse. */
@Controller(`${MCP_ROUTE}/oauth`)
@Public()
@UseFilters(McpOauthExceptionFilter)
@Throttle({ default: { limit: 60, ttl: 60_000 } })
export class McpOauthController {
  constructor(
    private readonly settings: McpSettingsService,
    private readonly tokens: McpTokenService,
  ) {}

  @Post('token')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async token(@Req() request: FastifyRequest): Promise<TokenResponse> {
    // Not invalid_grant, which would make the app forget a connection that works again once the server is back on.
    if (!(await this.settings.get()).enabled) {
      throw new McpOauthError('temporarily_unavailable', 'The MCP server is turned off', HttpStatus.SERVICE_UNAVAILABLE);
    }
    const { grant_type: grantType, resource } = parse(tokenBody, request.body);
    if (resource !== undefined && resource !== this.settings.url) throw new McpOauthError('invalid_target', 'Unknown resource');
    if (grantType === 'authorization_code') {
      const body = parse(codeGrant, request.body);
      return this.tokens.exchangeCode({
        code: body.code,
        clientId: body.client_id,
        redirectUri: body.redirect_uri,
        codeVerifier: body.code_verifier,
      });
    }
    if (grantType === 'refresh_token') {
      const body = parse(refreshGrant, request.body);
      return this.tokens.refresh({ refreshToken: body.refresh_token, clientId: body.client_id });
    }
    throw new McpOauthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
  }

  /** Answers the same whether or not the token existed. */
  @Post('revoke')
  @HttpCode(HttpStatus.OK)
  async revoke(@Req() request: FastifyRequest): Promise<void> {
    await this.tokens.revoke(parse(z.object({ token: field }), request.body).token);
  }
}
