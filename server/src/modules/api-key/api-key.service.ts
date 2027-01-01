import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  API_KEY_DEFAULT_EXPIRY_DAYS,
  API_KEY_GRANTABLE_PERMISSIONS,
  API_KEY_MAX_ACTIVE_PER_USER,
  Permission,
  type ApiKeyAccess,
  type ApiKeyAudience,
  type ApiKeyErrorCode,
  type ApiKeyIssuedAudience,
  type ApiKeySettings,
  type ApiKeySummary,
  type CreatedApiKey,
  type CreateApiKeyRequest,
} from '@bookorbit/types';

import { LibraryScopeService } from '../../common/library-scope/library-scope.service';
import { PermissionService } from '../../common/services/permission.service';
import type { RequestUser } from '../../common/types/request-user';
import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { AuthService } from '../auth/auth.service';
import { UserService } from '../user/user.service';
import { apiKeyHint, generateApiKeyToken, hashApiKeyToken } from './api-key-token';
import { ApiKeyRepository, type ApiKeyRecord, type NewApiKey } from './api-key.repository';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Revoked keys stay listed this long, and are deleted once revoked or expired for this long (C13). */
export const API_KEY_RETENTION_DAYS = 90;
const LIST_LIMIT = 200;
const PRUNE_BATCH_SIZE = 500;
const PRUNE_MAX_BATCHES = 100;
const GRANTABLE = new Set<string>(API_KEY_GRANTABLE_PERMISSIONS);

/** An app connecting through OAuth. It gets a key like any other MCP key, minus the token. */
export interface ConnectionRequest {
  clientId: string;
  name: string;
  sharePersonal: boolean;
  libraryIds: number[] | null;
  /** Omitted: the default lifetime. Null: never expires. */
  expiresInDays?: number | null;
}

interface ResolvedGrant {
  audience: ApiKeyIssuedAudience;
  sharePersonal: boolean;
  access: ApiKeyAccess;
  permissions: string[];
  admin: boolean;
  libraryIds: number[] | null;
  expiresAt: Date | null;
}

function refuse(errorCode: ApiKeyErrorCode, message: string): never {
  throw new BadRequestException({ message, errorCode });
}

function hostOf(clientId: string): string {
  return URL.canParse(clientId) ? new URL(clientId).host : clientId;
}

export function toApiKeySummary(record: ApiKeyRecord): ApiKeySummary {
  return {
    id: record.id,
    name: record.name,
    hint: record.tokenHint,
    audience: record.audience as ApiKeyAudience,
    sharePersonal: record.sharePersonal,
    connectedApp: record.oauthClientId === null ? null : hostOf(record.oauthClientId),
    access: record.access as ApiKeyAccess,
    permissions: record.permissions.filter((permission) => GRANTABLE.has(permission)),
    admin: record.admin,
    libraryIds: record.libraryLimited ? record.libraryIds : null,
    createdAt: record.createdAt.toISOString(),
    createdBy: record.createdBy !== null && record.createdByUsername !== null ? { id: record.createdBy, username: record.createdByUsername } : null,
    expiresAt: record.expiresAt?.toISOString() ?? null,
    lastUsedAt: record.lastUsedAt?.toISOString() ?? null,
    lastUsedIp: record.lastUsedIp,
    revokedAt: record.revokedAt?.toISOString() ?? null,
  };
}

@Injectable()
export class ApiKeyService {
  private readonly logger = new Logger(ApiKeyService.name);

  constructor(
    private readonly repo: ApiKeyRepository,
    private readonly appSettings: AppSettingsService,
    private readonly authService: AuthService,
    private readonly libraryScope: LibraryScopeService,
    private readonly permissions: PermissionService,
    private readonly users: UserService,
  ) {}

  getSettings(): Promise<ApiKeySettings> {
    return this.appSettings.getApiKeySettings();
  }

  async list(ownerId: number): Promise<ApiKeySummary[]> {
    const rows = await this.repo.listByUser(ownerId, new Date(Date.now() - API_KEY_RETENTION_DAYS * DAY_MS), LIST_LIMIT);
    return rows.map(toApiKeySummary);
  }

  /** `issuedBy` is the administrator issuing the key for its owner; omitted when the owner creates it. */
  async create(ownerId: number, input: CreateApiKeyRequest, issuedBy?: RequestUser): Promise<CreatedApiKey> {
    const settings = await this.assertEnabled();
    const owner = await this.loadOwner(ownerId);
    const grant = await this.resolveGrant(owner, input, settings);
    const token = generateApiKeyToken();
    const key = await this.insert(owner.id, input.name.trim(), grant, { token }, issuedBy?.id ?? null);
    const created = { key, token };
    this.logger.log(
      `[api-key.create] [end] userId=${owner.id} keyId=${created.key.id} issuedBy=${issuedBy?.id ?? 'self'} audience=${grant.audience} access=${grant.access} admin=${grant.admin} libraryLimited=${grant.libraryIds !== null} - API key created`,
    );
    return created;
  }

  /** Refuses what `connect` would refuse, so the person hears it on the consent page and not the app later. */
  async assertCanConnect(ownerId: number, request: ConnectionRequest): Promise<void> {
    const settings = await this.assertEnabled();
    await this.resolveGrant(await this.loadOwner(ownerId), { ...request, audience: 'mcp' }, settings);
    if ((await this.repo.countActive(ownerId)) >= API_KEY_MAX_ACTIVE_PER_USER) this.refuseLimitReached();
  }

  async connect(ownerId: number, request: ConnectionRequest): Promise<ApiKeySummary> {
    const settings = await this.assertEnabled();
    const owner = await this.loadOwner(ownerId);
    const grant = await this.resolveGrant(owner, { ...request, audience: 'mcp' }, settings);
    const key = await this.insert(owner.id, request.name, grant, { clientId: request.clientId }, null);
    this.logger.log(
      `[api-key.connect] [end] userId=${owner.id} keyId=${key.id} client="${sanitizeLogValue(request.clientId)}" libraryLimited=${grant.libraryIds !== null} - app connected`,
    );
    return key;
  }

  async rename(ownerId: number, keyId: number, name: string): Promise<ApiKeySummary> {
    await this.findLiveOwned(ownerId, keyId);
    if (!(await this.repo.rename(ownerId, keyId, name.trim()))) throw new NotFoundException('API key not found');
    return toApiKeySummary((await this.repo.findOwned(ownerId, keyId))!);
  }

  /**
   * A new secret for an existing key: the old token stops working the moment the new one is issued.
   * The grant is copied as it is; the lifetime restarts and is clamped to the current limit.
   */
  async regenerate(ownerId: number, keyId: number): Promise<CreatedApiKey> {
    const settings = await this.assertEnabled();
    const owner = await this.loadOwner(ownerId);
    const current = await this.findLiveOwned(ownerId, keyId);
    if (current.oauthClientId !== null) refuse('API_KEY_CONNECTED_APP', 'A connected app has no key to regenerate. Connect it again instead');
    if (current.audience === 'mcp') await this.assertMcpEnabled();
    const lifetimeDays = current.expiresAt ? Math.max(1, Math.round((current.expiresAt.getTime() - current.createdAt.getTime()) / DAY_MS)) : null;
    const cappedDays =
      settings.maxLifetimeDays === null ? lifetimeDays : Math.min(lifetimeDays ?? settings.maxLifetimeDays, settings.maxLifetimeDays);
    const grant: ResolvedGrant = {
      audience: current.audience as ApiKeyIssuedAudience,
      sharePersonal: current.sharePersonal,
      access: current.access as ApiKeyAccess,
      permissions: current.permissions.filter((permission) => GRANTABLE.has(permission)),
      admin: current.admin && owner.isSuperuser,
      libraryIds: current.libraryLimited ? current.libraryIds : null,
      expiresAt: cappedDays === null ? null : new Date(Date.now() + cappedDays * DAY_MS),
    };
    const token = generateApiKeyToken();
    const key = await this.insert(owner.id, current.name, grant, { token }, current.createdBy, current.id);
    const created = { key, token };
    this.logger.log(`[api-key.regenerate] [end] userId=${owner.id} oldKeyId=${current.id} keyId=${created.key.id} - API key regenerated`);
    return created;
  }

  async revoke(ownerId: number, keyId: number): Promise<ApiKeyRecord> {
    const key = await this.repo.findOwned(ownerId, keyId);
    if (!key) throw new NotFoundException('API key not found');
    if (!key.revokedAt) await this.repo.revoke(ownerId, keyId);
    return key;
  }

  async revokeAll(ownerId: number): Promise<{ revoked: number }> {
    const revoked = await this.repo.revokeAllByUser(ownerId);
    this.logger.log(`[api-key.revoke_all] [end] userId=${ownerId} revoked=${revoked} - API keys revoked`);
    return { revoked };
  }

  /**
   * An administrator may manage another user's keys only when they could manage that user: a
   * manager who is not a superuser cannot touch a superuser's keys (C11).
   */
  async assertCanManageKeysOf(actor: RequestUser, targetUserId: number): Promise<RequestUser> {
    // Any account, suspended included: revoking a suspended person's keys is the point of looking.
    const target = await this.users.findByIdWithPermissions(targetUserId);
    if (!target) throw new NotFoundException('User not found');
    if (target.isSuperuser && !actor.isSuperuser) {
      throw new ForbiddenException("Only administrators can manage an administrator's API keys");
    }
    return target;
  }

  /** Deletes keys revoked or expired more than the retention period ago, in bounded batches. */
  async pruneStale(): Promise<number> {
    const cutoff = new Date(Date.now() - API_KEY_RETENTION_DAYS * DAY_MS);
    let deleted = 0;
    for (let batch = 0; batch < PRUNE_MAX_BATCHES; batch++) {
      const removed = await this.repo.pruneBatch(cutoff, PRUNE_BATCH_SIZE);
      deleted += removed;
      if (removed < PRUNE_BATCH_SIZE) break;
    }
    return deleted;
  }

  private async assertEnabled(): Promise<ApiKeySettings> {
    const settings = await this.appSettings.getApiKeySettings();
    if (!settings.enabled) throw new ForbiddenException({ message: 'API keys are turned off on this server', errorCode: 'API_KEYS_DISABLED' });
    return settings;
  }

  private async assertMcpEnabled(): Promise<void> {
    if (!(await this.appSettings.getMcpEnabled())) {
      throw new ForbiddenException({ message: 'The MCP server is turned off on this server', errorCode: 'MCP_DISABLED' });
    }
  }

  private refuseLimitReached(): never {
    throw new ConflictException({
      message: `A user can have at most ${API_KEY_MAX_ACTIVE_PER_USER} active API keys`,
      errorCode: 'API_KEY_LIMIT_REACHED',
      errorMeta: { limit: API_KEY_MAX_ACTIVE_PER_USER },
    });
  }

  private async loadOwner(ownerId: number): Promise<RequestUser> {
    const owner = await this.authService.findActingUser(ownerId);
    if (!owner || !this.permissions.userHas(owner, Permission.ApiKeys)) {
      throw new BadRequestException({ message: 'This user is not allowed to have API keys', errorCode: 'API_KEY_OWNER_NOT_PERMITTED' });
    }
    return owner;
  }

  private async findLiveOwned(ownerId: number, keyId: number): Promise<ApiKeyRecord> {
    const key = await this.repo.findOwned(ownerId, keyId);
    if (!key) throw new NotFoundException('API key not found');
    if (key.revokedAt) throw new ConflictException('API key has been revoked');
    return key;
  }

  private async resolveGrant(owner: RequestUser, input: CreateApiKeyRequest, settings: ApiKeySettings): Promise<ResolvedGrant> {
    const audience = input.audience ?? 'api';
    const admin = input.admin === true;
    if (audience === 'mcp') {
      await this.assertMcpEnabled();
      if (admin || input.access === 'write' || input.permissions?.length) {
        refuse('API_KEY_AUDIENCE_MISMATCH', 'An MCP key is read-only and takes no permissions or administrator access');
      }
    } else if (input.sharePersonal) {
      refuse('API_KEY_AUDIENCE_MISMATCH', 'Only an MCP key can be given ratings, reviews and bookmarks');
    }
    const libraryIds = input.libraryIds?.length ? [...new Set(input.libraryIds)] : null;
    if (input.libraryIds && input.libraryIds.length === 0) {
      refuse('API_KEY_SCOPE_EXCEEDS_OWNER', 'Choose at least one library, or leave libraries empty for every library');
    }
    if (admin && !owner.isSuperuser) refuse('API_KEY_SCOPE_EXCEEDS_OWNER', "Only an administrator's key can have administrator access");
    if (admin && libraryIds) refuse('API_KEY_ADMIN_WITH_LIBRARIES', 'A key with administrator access cannot be limited to libraries');

    const permissions = [...new Set(input.permissions ?? [])];
    const notGrantable = permissions.filter((permission) => !GRANTABLE.has(permission));
    if (notGrantable.length) refuse('API_KEY_SCOPE_EXCEEDS_OWNER', `These permissions cannot be granted to a key: ${notGrantable.join(', ')}`);
    if (!owner.isSuperuser) {
      const missing = permissions.filter((permission) => !owner.permissions.includes(permission as Permission));
      if (missing.length) refuse('API_KEY_SCOPE_EXCEEDS_OWNER', `The owner does not hold: ${missing.join(', ')}`);
    }

    if (libraryIds) {
      const visible = new Set(await this.libraryScope.visibleIds(owner));
      const unreachable = libraryIds.filter((id) => !visible.has(id));
      if (unreachable.length) refuse('API_KEY_SCOPE_EXCEEDS_OWNER', `The owner cannot see libraries: ${unreachable.join(', ')}`);
    }

    return {
      audience,
      sharePersonal: input.sharePersonal === true,
      access: input.access ?? 'read',
      permissions,
      admin,
      libraryIds,
      expiresAt: this.resolveExpiry(input.expiresInDays, settings),
    };
  }

  private resolveExpiry(expiresInDays: number | null | undefined, settings: ApiKeySettings): Date | null {
    const cap = settings.maxLifetimeDays;
    const days = expiresInDays === undefined ? Math.min(API_KEY_DEFAULT_EXPIRY_DAYS, cap ?? API_KEY_DEFAULT_EXPIRY_DAYS) : expiresInDays;
    if (cap !== null && (days === null || days > cap)) {
      throw new BadRequestException({
        message: `Keys on this server can last at most ${cap} days`,
        errorCode: 'API_KEY_EXPIRY_EXCEEDS_CAP',
        errorMeta: { cap },
      });
    }
    return days === null ? null : new Date(Date.now() + days * DAY_MS);
  }

  private async insert(
    ownerId: number,
    name: string,
    grant: ResolvedGrant,
    holder: { token: string } | { clientId: string },
    createdBy: number | null,
    replacesId?: number,
  ): Promise<ApiKeySummary> {
    const row: NewApiKey = {
      userId: ownerId,
      createdBy,
      name,
      tokenHash: 'token' in holder ? hashApiKeyToken(holder.token) : null,
      tokenHint: 'token' in holder ? apiKeyHint(holder.token) : '',
      oauthClientId: 'clientId' in holder ? holder.clientId : null,
      audience: grant.audience,
      sharePersonal: grant.sharePersonal,
      access: grant.access,
      permissions: grant.permissions,
      admin: grant.admin,
      expiresAt: grant.expiresAt,
    };
    const result = await this.repo.insert(row, grant.libraryIds, API_KEY_MAX_ACTIVE_PER_USER, replacesId);
    if (result.status === 'limit_reached') this.refuseLimitReached();
    if (result.status === 'replaced_missing') throw new ConflictException('API key has been revoked');
    const record = await this.repo.findOwned(ownerId, result.id);
    if (!record) {
      this.logger.error(
        `[api-key.create] [fail] userId=${ownerId} keyId=${result.id} error="${sanitizeLogValue('created key not found')}" - API key vanished`,
      );
      throw new NotFoundException('API key not found');
    }
    return toApiKeySummary(record);
  }
}
