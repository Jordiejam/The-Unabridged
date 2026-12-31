import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

const BEARER = /^Bearer\s+(\S+)\s*$/i;

export function bearerToken(headers: IncomingHttpHeaders): string | null {
  return BEARER.exec(headers.authorization ?? '')?.[1] ?? null;
}

/**
 * Whose request limit a call counts toward. Hosted assistants call for many people from the same few
 * addresses, so the credential is counted rather than the address. Runs before the credential is checked.
 */
export function mcpRateLimitTracker(request: Record<string, unknown>): string {
  const { headers, ip } = request as { headers: IncomingHttpHeaders; ip?: string };
  const credential = headers['x-api-key'] ?? headers.authorization;
  if (typeof credential !== 'string') return `ip:${ip ?? 'unknown'}`;
  return `credential:${createHash('sha256').update(credential).digest('hex')}`;
}
