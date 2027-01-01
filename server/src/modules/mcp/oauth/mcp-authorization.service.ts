import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  API_KEY_DEFAULT_EXPIRY_DAYS,
  type ApproveMcpAuthorizationRequest,
  type McpAuthorizationPreview,
  type McpAuthorizationRedirect,
  type McpAuthorizationRequest,
  type McpErrorCode,
} from '@bookorbit/types';

import type { RequestUser } from '../../../common/types/request-user';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { ApiKeyService } from '../../api-key/api-key.service';
import { McpSettingsService } from '../mcp-settings.service';
import { isLoopback, matchesRedirect, McpClientMetadataService, refuseClient, type McpClient } from './mcp-client-metadata.service';
import { McpOauthRepository } from './mcp-oauth.repository';
import { CODE_LIFETIME_MS, hashSecret, newSecret } from './mcp-token.service';

const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

function refuseRequest(message: string): never {
  const errorCode: McpErrorCode = 'MCP_REQUEST_INVALID';
  throw new BadRequestException({ message, errorCode });
}

/** The person's side of connecting an app: what they are asked, and the code the app gets when they agree. */
@Injectable()
export class McpAuthorizationService {
  private readonly logger = new Logger(McpAuthorizationService.name);

  constructor(
    private readonly settings: McpSettingsService,
    private readonly clients: McpClientMetadataService,
    private readonly apiKeys: ApiKeyService,
    private readonly repo: McpOauthRepository,
  ) {}

  async preview(request: McpAuthorizationRequest): Promise<McpAuthorizationPreview> {
    const { client, redirect } = await this.check(request);
    return {
      clientName: client.name,
      clientHost: client.host,
      redirectHost: redirect.host,
      redirectIsLocal: isLoopback(redirect),
      refuseTo: this.redirectWith(request, { error: 'access_denied' }),
    };
  }

  async approve(user: RequestUser, request: ApproveMcpAuthorizationRequest): Promise<McpAuthorizationRedirect> {
    const { client } = await this.check(request);
    const sharePersonal = request.sharePersonal === true;
    const libraryIds = request.libraryIds ?? null;
    const lifetimeDays = request.expiresInDays === undefined ? await this.defaultLifetimeDays() : request.expiresInDays;
    await this.apiKeys.assertCanConnect(user.id, {
      clientId: client.clientId,
      name: client.name,
      sharePersonal,
      libraryIds,
      expiresInDays: lifetimeDays,
    });

    const code = newSecret('code');
    await this.repo.insertCode({
      codeHash: hashSecret(code),
      userId: user.id,
      clientId: client.clientId,
      clientName: client.name,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      sharePersonal,
      libraryIds,
      lifetimeDays,
      expiresAt: new Date(Date.now() + CODE_LIFETIME_MS),
    });
    this.logger.log(
      `[mcp.authorize] [end] userId=${user.id} client="${sanitizeLogValue(client.host)}" sharePersonal=${sharePersonal} libraryLimited=${libraryIds !== null} - app approved`,
    );
    return { redirectTo: this.redirectWith(request, { code }) };
  }

  private async defaultLifetimeDays(): Promise<number> {
    const { maxLifetimeDays } = await this.apiKeys.getSettings();
    return Math.min(API_KEY_DEFAULT_EXPIRY_DAYS, maxLifetimeDays ?? API_KEY_DEFAULT_EXPIRY_DAYS);
  }

  /**
   * Problems are shown on the page rather than sent to the redirect address, because until the app
   * is known to own that address, sending anyone there would make this server an open redirect.
   */
  private async check(request: McpAuthorizationRequest): Promise<{ client: McpClient; redirect: URL }> {
    await this.settings.assertEnabled();
    await this.settings.assertApiKeysEnabled();
    if (request.responseType !== 'code') refuseRequest('The app asked for an unsupported kind of sign-in');
    if (request.codeChallengeMethod !== 'S256' || !S256_CHALLENGE.test(request.codeChallenge)) refuseRequest('The app did not protect its request');
    if (request.resource !== undefined && request.resource !== this.settings.url) refuseRequest('The app asked for a different server');

    const client = await this.clients.resolve(request.clientId);
    if (!client.redirectUris.some((registered) => matchesRedirect(registered, request.redirectUri)) || !URL.canParse(request.redirectUri)) {
      refuseClient('The app asked to return to an address it does not own');
    }
    const redirect = new URL(request.redirectUri);
    if (redirect.hash || redirect.username || redirect.password) {
      refuseClient('The app asked to return to an invalid address');
    }
    if (redirect.protocol !== 'https:' && !(redirect.protocol === 'http:' && isLoopback(redirect))) {
      refuseClient('The app asked to return to an address that is not secure');
    }
    return { client, redirect };
  }

  private redirectWith({ redirectUri, state }: McpAuthorizationRequest, result: Record<string, string>): string {
    const url = new URL(redirectUri);
    for (const [name, value] of Object.entries({ ...result, ...(state === undefined ? {} : { state }), iss: this.settings.issuer })) {
      url.searchParams.set(name, value);
    }
    return url.href;
  }
}
