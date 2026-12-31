import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { McpErrorCode, McpSettings } from '@bookorbit/types';

import { appConfig } from '../../config/config';
import { AppSettingsService } from '../app-settings/app-settings.service';
import { MCP_API_PATH, MCP_CONSENT_PATH, PROTECTED_RESOURCE_METADATA_ROUTE } from './mcp.constants';

/** Whether the MCP server is on, and every address it is known by. */
@Injectable()
export class McpSettingsService {
  /** The site's own address, which is also the OAuth issuer. */
  readonly issuer: string;
  /** The MCP address, which is also the OAuth resource. Clients compare it character by character. */
  readonly url: string;
  readonly consentUrl: string;
  readonly resourceMetadataUrl: string;

  constructor(
    private readonly appSettings: AppSettingsService,
    @Inject(appConfig.KEY) app: Pick<ConfigType<typeof appConfig>, 'appUrl'>,
  ) {
    this.issuer = app.appUrl.replace(/\/+$/, '');
    this.url = `${this.issuer}${MCP_API_PATH}`;
    this.consentUrl = `${this.issuer}${MCP_CONSENT_PATH}`;
    this.resourceMetadataUrl = `${this.issuer}/${PROTECTED_RESOURCE_METADATA_ROUTE}${MCP_API_PATH}`;
  }

  async get(): Promise<McpSettings> {
    return { enabled: await this.appSettings.getMcpEnabled(), url: this.url, secure: this.url.startsWith('https://') };
  }

  async update(enabled: boolean): Promise<McpSettings> {
    await this.appSettings.setMcpEnabled(enabled);
    return this.get();
  }

  async assertEnabled(): Promise<void> {
    if (await this.appSettings.getMcpEnabled()) return;
    const errorCode: McpErrorCode = 'MCP_DISABLED';
    throw new ForbiddenException({ message: 'The MCP server is turned off on this server', errorCode });
  }
}
