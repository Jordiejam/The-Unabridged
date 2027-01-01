import { HEADERS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import type { ConfigService } from '@nestjs/config';
import { PRODUCT_IDENTITY, SERVER_FEATURES } from '@bookorbit/types';

import { IS_PUBLIC_KEY } from '../../common/decorators/public.decorator';
import { appConfig } from '../../config/config';
import type { AiSettingsService } from '../ai/ai-settings.service';
import type { AppSettingsService } from '../app-settings/app-settings.service';
import { AppInfoService } from '../app-info/app-info.service';
import type { ReadingHelpService } from '../reading-help/reading-help.service';
import type { StoryGuidesService } from '../story-guides/story-guides.service';
import type { VisionScanService } from '../vision-scan/vision-scan.service';
import { ServerIdentityController } from './server-identity.controller';
import type { ServerIdentityRepository } from './server-identity.repository';
import { ServerIdentityService } from './server-identity.service';

describe('BookOrbit mobile compatibility contract', () => {
  const ORIGINAL_ENV = process.env;
  const instanceId = '538a27ca-87ef-47bc-a195-13c8597c3529';

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    delete process.env.NATIVE_REDIRECT_URI;
    delete process.env.GITHUB_RELEASES_REPO;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it('keeps PRODUCT_IDENTITY distinct for branding while preserving protocol and legal links', () => {
    expect(PRODUCT_IDENTITY.name).toBe('The Unabridged');
    expect(PRODUCT_IDENTITY.protocolProduct).toBe('bookorbit');
    expect(PRODUCT_IDENTITY.sourceUrl).toBe('https://github.com/Jordiejam/The-Unabridged');
    expect(PRODUCT_IDENTITY.upstream.url).toBe('https://github.com/bookorbit/bookorbit');
  });

  it('returns the immutable bookorbit server-identity payload', async () => {
    const repo = { getOrCreate: vi.fn().mockResolvedValue(instanceId) } as unknown as ServerIdentityRepository;
    const service = new ServerIdentityService(repo);

    await expect(service.getIdentity()).resolves.toEqual({
      product: 'bookorbit',
      protocolVersion: 1,
      instanceId,
    });
  });

  it('exposes GET /server-identity as a public no-store endpoint', () => {
    const controllerPath = Reflect.getMetadata(PATH_METADATA, ServerIdentityController);
    const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, ServerIdentityController.prototype.getIdentity);
    const headers = Reflect.getMetadata(HEADERS_METADATA, ServerIdentityController.prototype.getIdentity) as Array<{ name: string; value: string }>;

    expect(controllerPath).toBe('server-identity');
    expect(isPublic).toBe(true);
    expect(headers).toContainEqual({ name: 'Cache-Control', value: 'no-store' });
  });

  it('defaults native OAuth redirect to bookorbit scheme and release checks to this fork', () => {
    const config = appConfig();

    expect(config.nativeRedirectUri).toBe('bookorbit://oauth2-callback');
    expect(config.githubReleasesRepo).toBe('Jordiejam/The-Unabridged');
  });

  it('returns the app-info fields expected by official BookOrbit mobile clients', async () => {
    const config = {
      get: vi.fn((key: string) => {
        if (key === 'app.version') return 'Local build';
        if (key === 'app.githubReleasesRepo') return PRODUCT_IDENTITY.githubRepo;
        return undefined;
      }),
    } as unknown as ConfigService;
    const appSettings = {
      isUpdateCheckEnabled: vi.fn().mockResolvedValue(false),
      getMaxUploadSizeMb: vi.fn().mockResolvedValue(500),
      getValues: vi.fn().mockResolvedValue(new Map()),
    } as unknown as AppSettingsService;
    const identity = {
      getIdentity: vi.fn().mockResolvedValue({ product: 'bookorbit', protocolVersion: 1, instanceId }),
    } as unknown as ServerIdentityService;
    const emptyAi = { appInfo: vi.fn().mockResolvedValue(undefined) };
    const aiSettings = { featureConfiguration: vi.fn().mockResolvedValue(undefined) } as unknown as AiSettingsService;

    const service = new AppInfoService(
      config,
      appSettings,
      identity,
      emptyAi as unknown as StoryGuidesService,
      emptyAi as unknown as VisionScanService,
      emptyAi as unknown as ReadingHelpService,
      aiSettings,
      {},
    );

    const info = await service.getAppInfo();
    expect(info).toEqual({
      instanceId,
      version: 'Local build',
      updateAvailable: null,
      latestVersion: null,
      maxUploadSizeMb: 500,
      features: [...SERVER_FEATURES],
      readAloud: { workerConfigured: false },
    });
    expect(info.features).toContain('server-connection-identity');
  });
});
