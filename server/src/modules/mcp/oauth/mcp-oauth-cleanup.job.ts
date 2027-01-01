import { Injectable, Logger } from '@nestjs/common';
import { CronExpression } from '@nestjs/schedule';

import { SystemCron } from '../../../common/decorators/system-cron.decorator';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { McpTokenService } from './mcp-token.service';

@Injectable()
export class McpOauthCleanupJob {
  private readonly logger = new Logger(McpOauthCleanupJob.name);

  constructor(private readonly tokens: McpTokenService) {}

  @SystemCron(CronExpression.EVERY_DAY_AT_1AM)
  async runCleanup(): Promise<void> {
    const start = Date.now();
    this.logger.log('[mcp.oauth_cleanup] [start] - pruning expired MCP codes and tokens');
    try {
      const deleted = await this.tokens.pruneExpired();
      this.logger.log(`[mcp.oauth_cleanup] [end] durationMs=${Date.now() - start} deleted=${deleted} - expired MCP codes and tokens pruned`);
    } catch (err: unknown) {
      const errorClass = err instanceof Error ? err.constructor.name : 'Error';
      const error = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `[mcp.oauth_cleanup] [fail] durationMs=${Date.now() - start} errorClass=${errorClass} error="${sanitizeLogValue(error)}" - pruning MCP codes and tokens failed`,
      );
    }
  }
}
