import { createHash } from 'node:crypto';
import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { generateApiKeyToken } from '../../api-key/api-key-token';
import { mcpRateLimitTracker } from '../mcp-bearer';
import { McpAuthGuard } from '../mcp-auth.guard';
import { McpSettingsService } from '../mcp-settings.service';
import { McpAuthorizationService } from './mcp-authorization.service';
import { McpTokenService, newSecret } from './mcp-token.service';

const validChallenge = createHash('sha256').update('a'.repeat(43)).digest('base64url');

describe('MCP security fixes', () => {
  it('hashes well-formed API keys in mcpRateLimitTracker', () => {
    const key = generateApiKeyToken();
    const tracked = mcpRateLimitTracker({ headers: { 'x-api-key': key }, ip: '10.0.0.1' });
    expect(tracked).toMatch(/^credential:[0-9a-f]{64}$/);
  });

  it('rejects mismatched token kinds in McpTokenService', async () => {
    const repo = {
      findToken: vi.fn(),
      markUsed: vi.fn(),
      insertTokens: vi.fn(),
    };
    const apiKeys = { revoke: vi.fn() };
    const authenticator = { actorForStoredKey: vi.fn().mockResolvedValue({ id: 1 }) };
    const service = new McpTokenService(repo as never, apiKeys as never, authenticator as never);

    repo.findToken.mockResolvedValueOnce({
      id: 1,
      kind: 'refresh',
      keyId: 7,
      ownerId: 1,
      clientId: 'https://assistant.example/app',
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
      keyExpiresAt: null,
    });
    expect(await service.findAccess(newSecret('access'))).toBeNull();

    repo.findToken.mockResolvedValueOnce({
      id: 2,
      kind: 'access',
      keyId: 7,
      ownerId: 1,
      clientId: 'https://assistant.example/app',
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
      keyExpiresAt: null,
    });
    await expect(service.refresh({ refreshToken: newSecret('refresh'), clientId: 'https://assistant.example/app' })).rejects.toMatchObject({
      code: 'invalid_grant',
    });
  });

  it('does not re-revoke an already revoked key when a used refresh token is replayed', async () => {
    const repo = {
      findToken: vi.fn().mockResolvedValue({
        id: 3,
        kind: 'refresh',
        keyId: 9,
        ownerId: 2,
        clientId: 'https://assistant.example/app',
        expiresAt: new Date(Date.now() + 60_000),
        usedAt: new Date(Date.now() - 10 * 60_000),
        keyExpiresAt: null,
      }),
      markUsed: vi.fn(),
    };
    const apiKeys = { revoke: vi.fn() };
    const authenticator = { actorForStoredKey: vi.fn().mockResolvedValue(null) };
    const service = new McpTokenService(repo as never, apiKeys as never, authenticator as never);

    await expect(service.refresh({ refreshToken: newSecret('refresh'), clientId: 'https://assistant.example/app' })).rejects.toMatchObject({
      code: 'invalid_grant',
    });
    expect(apiKeys.revoke).not.toHaveBeenCalled();
  });

  it('rejects authorization preview when API keys are disabled or redirect URI has fragment or credentials', async () => {
    const appSettings = {
      getMcpEnabled: vi.fn().mockResolvedValue(true),
      getApiKeySettings: vi.fn().mockResolvedValue({ enabled: false, maxLifetimeDays: null }),
      setMcpEnabled: vi.fn(),
    };
    const settings = new McpSettingsService(appSettings as never, { appUrl: 'https://books.example' });
    const clients = {
      resolve: vi.fn().mockResolvedValue({
        clientId: 'https://assistant.example/app',
        name: 'Assistant',
        host: 'assistant.example',
        redirectUris: ['https://assistant.example/cb#frag', 'https://user:pass@assistant.example/cb'],
      }),
    };
    const service = new McpAuthorizationService(settings, clients as never, {} as never, {} as never);
    const base = {
      clientId: 'https://assistant.example/app',
      responseType: 'code',
      codeChallenge: validChallenge,
      codeChallengeMethod: 'S256',
    };

    await expect(service.preview({ ...base, redirectUri: 'https://assistant.example/cb#frag' })).rejects.toThrow(ForbiddenException);

    appSettings.getApiKeySettings.mockResolvedValue({ enabled: true, maxLifetimeDays: null });
    await expect(service.preview({ ...base, redirectUri: 'https://assistant.example/cb#frag' })).rejects.toMatchObject({
      response: expect.objectContaining({ errorCode: 'MCP_CLIENT_INVALID' }),
    });
    await expect(service.preview({ ...base, redirectUri: 'https://user:pass@assistant.example/cb' })).rejects.toMatchObject({
      response: expect.objectContaining({ errorCode: 'MCP_CLIENT_INVALID' }),
    });
  });

  it('returns ForbiddenException instead of throwing TypeError when APP_URL is malformed', async () => {
    const appSettings = {
      getMcpEnabled: vi.fn().mockResolvedValue(true),
      getApiKeySettings: vi.fn().mockResolvedValue({ enabled: true, maxLifetimeDays: null }),
      setMcpEnabled: vi.fn(),
    };
    const settings = new McpSettingsService(appSettings as never, { appUrl: 'not-a-valid-url' });
    const guard = new McpAuthGuard(settings, {} as never, {} as never, { publicDemo: false });
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ headers: { origin: 'https://evil.example' }, ip: '10.0.0.1' }),
        getResponse: () => ({ header: vi.fn() }),
      }),
    } as unknown as ExecutionContext;

    await expect(guard.canActivate(context)).rejects.toThrow(ForbiddenException);
  });
});
