import { Module } from '@nestjs/common';

import { ApiKeyModule } from '../api-key/api-key.module';
import { AppSettingsModule } from '../app-settings/app-settings.module';
import { AudiobookModule } from '../audiobook/audiobook.module';
import { BookModule } from '../book/book.module';
import { BookmarkModule } from '../bookmark/bookmark.module';
import { ReadingHistoryModule } from '../reading-history/reading-history.module';
import { ReadingTimelineModule } from '../reading-timeline/reading-timeline.module';
import { McpAuthGuard } from './mcp-auth.guard';
import { McpServerFactory } from './mcp-server.factory';
import { McpSettingsService } from './mcp-settings.service';
import { McpController } from './mcp.controller';
import { McpAuthorizationController } from './oauth/mcp-authorization.controller';
import { McpAuthorizationService } from './oauth/mcp-authorization.service';
import { McpClientMetadataService } from './oauth/mcp-client-metadata.service';
import { McpOauthCleanupJob } from './oauth/mcp-oauth-cleanup.job';
import { McpDiscoveryController, McpOauthController } from './oauth/mcp-oauth.controller';
import { McpOauthRepository } from './oauth/mcp-oauth.repository';
import { McpTokenService } from './oauth/mcp-token.service';
import { ActivityTools } from './tools/activity.tools';
import { LibraryTools } from './tools/library.tools';
import { PersonalTools } from './tools/personal.tools';
import { PositionService } from './tools/position.service';

@Module({
  imports: [ApiKeyModule, AppSettingsModule, AudiobookModule, BookModule, BookmarkModule, ReadingHistoryModule, ReadingTimelineModule],
  controllers: [McpController, McpDiscoveryController, McpOauthController, McpAuthorizationController],
  providers: [
    McpSettingsService,
    McpAuthGuard,
    McpServerFactory,
    LibraryTools,
    ActivityTools,
    PersonalTools,
    PositionService,
    McpAuthorizationService,
    McpClientMetadataService,
    McpOauthRepository,
    McpTokenService,
    McpOauthCleanupJob,
  ],
})
export class McpModule {}
