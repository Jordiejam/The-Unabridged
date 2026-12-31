import { createHash, randomBytes } from 'node:crypto';

import { HttpException, Injectable, Logger } from '@nestjs/common';

import { ApiKeyAuthenticator } from '../../api-key/api-key.authenticator';
import { ApiKeyService } from '../../api-key/api-key.service';
import { McpOauthError } from './mcp-oauth.error';
import { McpOauthRepository } from './mcp-oauth.repository';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
export const CODE_LIFETIME_MS = 5 * MINUTE_MS;
const ACCESS_LIFETIME_MS = 60 * MINUTE_MS;
/** Restarts with every refresh, so only an app left unused this long has to be connected again. */
const REFRESH_LIFETIME_MS = 90 * DAY_MS;
/** An app that lost the answer to a refresh may ask again this soon. Later, the token has been copied. */
const REFRESH_RETRY_MS = MINUTE_MS;

const PREFIX = { code: 'mcp_ac_', access: 'mcp_at_', refresh: 'mcp_rt_' } as const;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
export const MCP_SCOPE = 'library:read';

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export function newSecret(kind: keyof typeof PREFIX): string {
  return `${PREFIX[kind]}${randomBytes(32).toString('base64url')}`;
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

function isSecret(kind: keyof typeof PREFIX, value: string): boolean {
  return value.startsWith(PREFIX[kind]) && SECRET.test(value.slice(PREFIX[kind].length));
}

const invalidGrant = () => new McpOauthError('invalid_grant', 'The code or token is not valid any more. Connect again');

/** Tokens of connected apps. Each belongs to an API key row, whose state decides what they are still worth. */
@Injectable()
export class McpTokenService {
  private readonly logger = new Logger(McpTokenService.name);

  constructor(
    private readonly repo: McpOauthRepository,
    private readonly apiKeys: ApiKeyService,
    private readonly authenticator: ApiKeyAuthenticator,
  ) {}

  /** The key an access token belongs to, or null. The caller still checks the key itself. */
  async findAccess(token: string): Promise<{ keyId: number; ownerId: number } | null> {
    if (!isSecret('access', token)) return null;
    const found = await this.repo.findToken(hashSecret(token));
    if (!found || found.expiresAt.getTime() <= Date.now()) return null;
    return { keyId: found.keyId, ownerId: found.ownerId };
  }

  async exchangeCode(input: { code: string; clientId: string; redirectUri: string; codeVerifier: string }): Promise<TokenResponse> {
    if (!isSecret('code', input.code)) throw invalidGrant();
    const codeHash = hashSecret(input.code);
    const code = await this.repo.claimCode(codeHash);
    if (!code) {
      await this.revokeReplayedCode(codeHash);
      throw invalidGrant();
    }
    const challenge = createHash('sha256').update(input.codeVerifier).digest('base64url');
    if (code.clientId !== input.clientId || code.redirectUri !== input.redirectUri || code.codeChallenge !== challenge) throw invalidGrant();

    const key = await this.connect(code);
    await this.repo.recordCodeKey(code.id, key.id);
    return this.issue(key.id, key.expiresAt ? new Date(key.expiresAt) : null);
  }

  async refresh(input: { refreshToken: string; clientId: string }): Promise<TokenResponse> {
    if (!isSecret('refresh', input.refreshToken)) throw invalidGrant();
    const token = await this.repo.findToken(hashSecret(input.refreshToken));
    if (!token || token.clientId !== input.clientId || token.expiresAt.getTime() <= Date.now()) throw invalidGrant();
    if (token.usedAt && Date.now() - token.usedAt.getTime() > REFRESH_RETRY_MS) {
      await this.revokeCompromised(token.ownerId, token.keyId, 'refresh_reused');
      throw invalidGrant();
    }
    if (!(await this.authenticator.actorForStoredKey(token.keyId, token.ownerId, 'mcp'))) throw invalidGrant();
    await this.repo.markUsed(token.id);
    return this.issue(token.keyId, token.keyExpiresAt);
  }

  /** Giving up either token ends the whole connection, which is what disconnecting an app means. */
  async revoke(token: string): Promise<void> {
    if (!isSecret('access', token) && !isSecret('refresh', token)) return;
    const found = await this.repo.findToken(hashSecret(token));
    if (found) await this.apiKeys.revoke(found.ownerId, found.keyId);
  }

  async pruneExpired(): Promise<number> {
    return this.repo.deleteExpired(new Date(Date.now() - DAY_MS));
  }

  private async connect(code: NonNullable<Awaited<ReturnType<McpOauthRepository['claimCode']>>>) {
    try {
      return await this.apiKeys.connect(code.userId, {
        clientId: code.clientId,
        name: code.clientName,
        sharePersonal: code.sharePersonal,
        libraryIds: code.libraryIds,
        expiresInDays: code.lifetimeDays,
      });
    } catch (err) {
      // What the person approved a moment ago may no longer be allowed, such as a library taken from them.
      if (err instanceof HttpException && err.getStatus() < 500) throw invalidGrant();
      throw err;
    }
  }

  private async issue(apiKeyId: number, keyExpiresAt: Date | null): Promise<TokenResponse> {
    const until = (lifetimeMs: number) => new Date(Math.min(Date.now() + lifetimeMs, keyExpiresAt?.getTime() ?? Infinity));
    const access = newSecret('access');
    const refresh = newSecret('refresh');
    const accessExpiresAt = until(ACCESS_LIFETIME_MS);
    await this.repo.insertTokens([
      { apiKeyId, kind: 'access', tokenHash: hashSecret(access), expiresAt: accessExpiresAt },
      { apiKeyId, kind: 'refresh', tokenHash: hashSecret(refresh), expiresAt: until(REFRESH_LIFETIME_MS) },
    ]);
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: Math.max(1, Math.floor((accessExpiresAt.getTime() - Date.now()) / 1000)),
      refresh_token: refresh,
      scope: MCP_SCOPE,
    };
  }

  private async revokeReplayedCode(codeHash: string): Promise<void> {
    const used = await this.repo.findUsedCode(codeHash);
    if (used?.apiKeyId) await this.revokeCompromised(used.userId, used.apiKeyId, 'code_reused');
  }

  private async revokeCompromised(ownerId: number, keyId: number, reason: string): Promise<void> {
    await this.apiKeys.revoke(ownerId, keyId);
    this.logger.warn(`[mcp.oauth_reuse] [end] userId=${ownerId} keyId=${keyId} reason=${reason} - connection revoked`);
  }
}
