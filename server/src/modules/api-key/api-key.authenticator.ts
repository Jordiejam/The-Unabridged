import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import {
  API_KEY_GRANTABLE_PERMISSIONS,
  AuthenticationMethod,
  Permission,
  RESTRICTIVE_PERMISSIONS,
  type ApiKeyAccess,
  type ApiKeyErrorCode,
  type ApiKeyIssuedAudience,
} from '@bookorbit/types';

import { PermissionService } from '../../common/services/permission.service';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { AuthService } from '../auth/auth.service';
import { ApiKeyFailureLimiter } from './api-key-failure-limiter';
import { hasValidApiKeyChecksum, hashApiKeyToken } from './api-key-token';
import { ApiKeyRepository, type ApiKeyRecord } from './api-key.repository';

const GRANTABLE = new Set<string>(API_KEY_GRANTABLE_PERMISSIONS);

type RefusalReason = 'malformed' | 'disabled' | 'unknown' | 'revoked' | 'expired' | 'audience' | 'owner_inactive' | 'owner_not_permitted';

class ApiKeyRefusal extends UnauthorizedException {
  constructor(
    readonly reason: RefusalReason,
    readonly keyId: number | null,
    errorCode?: ApiKeyErrorCode,
  ) {
    super(errorCode ? { message: 'API keys are turned off on this server', errorCode } : 'Invalid API key');
  }
}

/**
 * The owner as the key may act: their permissions cut down to the key's grant, administrator power
 * only when the key carries it, and their restrictions kept whatever the grant says. Recomputed on
 * every request, so demoting or restricting the owner shrinks their keys at once.
 */
export function narrowToApiKey(owner: RequestUser, key: ApiKeyRecord): RequestUser {
  const granted = key.permissions.filter(
    (permission) => GRANTABLE.has(permission) && (owner.isSuperuser || owner.permissions.includes(permission as Permission)),
  ) as Permission[];
  const restrictions = owner.permissions.filter((permission) => RESTRICTIVE_PERMISSIONS.includes(permission));
  return {
    ...owner,
    sessionId: undefined,
    isSuperuser: owner.isSuperuser && key.admin,
    isDefaultPassword: false,
    authenticationMethod: AuthenticationMethod.ApiKey,
    permissions: [...new Set([...granted, ...restrictions])],
    credential: {
      kind: 'api_key',
      keyId: key.id,
      keyName: key.name,
      audience: key.audience as ApiKeyIssuedAudience,
      access: key.access as ApiKeyAccess,
      sharePersonal: key.sharePersonal,
      libraryIds: key.libraryLimited ? key.libraryIds : null,
      ownerIsSuperuser: owner.isSuperuser,
    },
  };
}

@Injectable()
export class ApiKeyAuthenticator {
  private readonly logger = new Logger(ApiKeyAuthenticator.name);

  constructor(
    private readonly repo: ApiKeyRepository,
    private readonly appSettings: AppSettingsService,
    private readonly authService: AuthService,
    private readonly permissions: PermissionService,
    private readonly limiter: ApiKeyFailureLimiter,
  ) {}

  /** `audience` is the door being knocked on: a key made for one is refused at the other. */
  authenticate(token: string, address: string | null, audience: ApiKeyIssuedAudience = 'api'): Promise<RequestUser> {
    return this.limited(address, () => this.verify(token, address, audience));
  }

  /**
   * An app connected through OAuth, whose tokens live outside this module: `resolve` finds the key
   * its token belongs to, or null for a token that is unknown or expired.
   */
  authenticateConnection(address: string | null, resolve: () => Promise<{ keyId: number; ownerId: number } | null>): Promise<RequestUser> {
    return this.limited(address, async () => {
      await this.assertEnabled();
      const found = await resolve();
      if (!found) throw new ApiKeyRefusal('unknown', null);
      return this.admit(await this.repo.findOwned(found.ownerId, found.keyId), address, 'mcp');
    });
  }

  private async limited(address: string | null, verify: () => Promise<RequestUser>): Promise<RequestUser> {
    this.limiter.assertNotBlocked(address);
    try {
      return await verify();
    } catch (err) {
      if (err instanceof ApiKeyRefusal) {
        this.limiter.recordFailure(address);
        this.logger.warn(
          `[api-key.auth] [fail] keyId=${err.keyId ?? 'none'} reason=${err.reason} ip="${sanitizeLogValue(address ?? 'unknown')}" - API key refused`,
        );
      }
      throw err;
    }
  }

  /**
   * The owner as a stored key may act right now, for work a key started that outlives its request,
   * such as a bulk run. The same checks as a presented key, without a token, the failure limiter or
   * a last-used update; null whenever the key could no longer authenticate.
   */
  async actorForStoredKey(keyId: number, ownerId: number, audience: ApiKeyIssuedAudience = 'api'): Promise<RequestUser | null> {
    const settings = await this.appSettings.getApiKeySettings();
    if (!settings.enabled) return null;
    const key = await this.repo.findOwned(ownerId, keyId);
    if (!key || key.revokedAt || key.audience !== audience) return null;
    if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) return null;
    const owner = await this.authService.findActingUser(key.userId);
    if (!owner || !this.permissions.userHas(owner, Permission.ApiKeys)) return null;
    return narrowToApiKey(owner, key);
  }

  private async verify(token: string, address: string | null, audience: ApiKeyIssuedAudience): Promise<RequestUser> {
    if (!hasValidApiKeyChecksum(token)) throw new ApiKeyRefusal('malformed', null);
    await this.assertEnabled();
    return this.admit(await this.repo.findByHash(hashApiKeyToken(token)), address, audience);
  }

  private async assertEnabled(): Promise<void> {
    const settings = await this.appSettings.getApiKeySettings();
    if (!settings.enabled) throw new ApiKeyRefusal('disabled', null, 'API_KEYS_DISABLED');
  }

  private async admit(key: ApiKeyRecord | null, address: string | null, audience: ApiKeyIssuedAudience): Promise<RequestUser> {
    if (!key) throw new ApiKeyRefusal('unknown', null);
    if (key.revokedAt) throw new ApiKeyRefusal('revoked', key.id);
    if (key.expiresAt && key.expiresAt.getTime() <= Date.now()) throw new ApiKeyRefusal('expired', key.id);
    if (key.audience !== audience) throw new ApiKeyRefusal('audience', key.id);

    const owner = await this.authService.findActingUser(key.userId);
    if (!owner) throw new ApiKeyRefusal('owner_inactive', key.id);
    if (!this.permissions.userHas(owner, Permission.ApiKeys)) throw new ApiKeyRefusal('owner_not_permitted', key.id);

    this.repo.touchLastUsed(key.id, address).catch((err: unknown) => {
      const errorClass = err instanceof Error ? err.constructor.name : 'Error';
      const error = err instanceof Error ? err.message : String(err);
      this.logger.warn(`[api-key.touch] [fail] keyId=${key.id} errorClass=${errorClass} error="${sanitizeLogValue(error)}" - last use not recorded`);
    });

    return narrowToApiKey(owner, key);
  }
}
