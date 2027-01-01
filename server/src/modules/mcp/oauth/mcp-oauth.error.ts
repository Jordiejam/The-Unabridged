import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { FastifyReply } from 'fastify';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';

type McpOauthErrorCode =
  'invalid_request' | 'invalid_grant' | 'invalid_target' | 'unsupported_grant_type' | 'temporarily_unavailable' | 'server_error';

/** An error in the shape OAuth clients read, which decides whether they retry or ask the person to sign in again. */
export class McpOauthError extends HttpException {
  constructor(
    readonly code: McpOauthErrorCode,
    description: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
  ) {
    super(description, status);
  }
}

@Catch()
export class McpOauthExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(McpOauthExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const status = exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const failed = status >= 500 && !(exception instanceof McpOauthError);
    if (failed) {
      const error = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(`[mcp.oauth] [fail] errorClass=${error.constructor.name} error="${sanitizeLogValue(error.message)}" - MCP sign-in failed`);
    }
    void host
      .switchToHttp()
      .getResponse<FastifyReply>()
      .status(status)
      .header('Cache-Control', 'no-store')
      .send({
        error: this.codeOf(exception, status),
        error_description: failed ? 'Something went wrong' : (exception as HttpException).message,
      });
  }

  private codeOf(exception: unknown, status: number): McpOauthErrorCode {
    if (exception instanceof McpOauthError) return exception.code;
    if (status === 429) return 'temporarily_unavailable';
    return status >= 500 ? 'server_error' : 'invalid_request';
  }
}
