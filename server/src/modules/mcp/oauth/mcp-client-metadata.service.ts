import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { McpErrorCode } from '@bookorbit/types';
import { z } from 'zod';

import { readBoundedText } from '../../../common/utils/bounded-response';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { safeFetch } from '../../../common/utils/safe-fetch';

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 64 * 1024;
const NAME_MAX = 80;

const documentSchema = z.object({
  client_id: z.string(),
  client_name: z.string().optional(),
  redirect_uris: z.array(z.string().max(2_000)).min(1).max(50),
});

export interface McpClient {
  clientId: string;
  /** What the app calls itself. Anyone can claim any name, so it is always shown beside `host`. */
  name: string;
  host: string;
  redirectUris: string[];
}

export function isLoopback(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

/** A program on the person's device listens on whatever port is free, so the port alone may differ. */
export function matchesRedirect(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  if (!URL.canParse(registered) || !URL.canParse(requested)) return false;
  const a = new URL(registered);
  const b = new URL(requested);
  if (a.protocol !== 'http:' || !isLoopback(a)) return false;
  a.port = '';
  b.port = '';
  return a.href === b.href;
}

export function refuseClient(message: string): never {
  const errorCode: McpErrorCode = 'MCP_CLIENT_INVALID';
  throw new BadRequestException({ message, errorCode });
}

function assertClientIdUrl(clientId: string): URL {
  const url = URL.canParse(clientId) ? new URL(clientId) : null;
  if (!url || url.protocol !== 'https:' || url.href !== clientId || url.pathname === '/' || url.hash || url.username || url.password) {
    refuseClient('The app has no valid address to identify it');
  }
  return url;
}

/**
 * An app is identified by the https address of a public document about it, so nothing is registered
 * here and no unknown caller can write to the database. The document is fetched for every sign-in.
 */
@Injectable()
export class McpClientMetadataService {
  private readonly logger = new Logger(McpClientMetadataService.name);

  async resolve(clientId: string): Promise<McpClient> {
    const url = assertClientIdUrl(clientId);
    const document = documentSchema.safeParse(await this.fetchDocument(url));
    if (!document.success || document.data.client_id !== clientId) refuseClient("The app's details could not be read");
    const name = (document.data.client_name ?? '').replace(/[\p{C}\p{Z}]+/gu, ' ').trim();
    return { clientId, name: name.slice(0, NAME_MAX) || url.host, host: url.host, redirectUris: document.data.redirect_uris };
  }

  private async fetchDocument(url: URL): Promise<unknown> {
    try {
      const response = await safeFetch(
        url.href,
        { redirect: 'error', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) },
        { pinResolvedAddress: true },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return JSON.parse(await readBoundedText(response, MAX_BYTES)) as unknown;
    } catch (err) {
      const errorClass = err instanceof Error ? err.constructor.name : 'Error';
      const error = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `[mcp.client_metadata] [fail] host="${sanitizeLogValue(url.host)}" errorClass=${errorClass} error="${sanitizeLogValue(error)}" - app details not fetched`,
      );
      return refuseClient("The app's details could not be fetched");
    }
  }
}
