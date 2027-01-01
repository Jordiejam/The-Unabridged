import { createHash } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

import { hasValidApiKeyChecksum } from '../api-key/api-key-token';

const BEARER = /^Bearer\s+(\S+)\s*$/i;
export const MCP_TOKEN_PREFIX = { code: 'mcp_ac_', access: 'mcp_at_', refresh: 'mcp_rt_' } as const;
const MCP_SECRET_BODY = /^[A-Za-z0-9_-]{43}$/;

export function isMcpSecret(kind: keyof typeof MCP_TOKEN_PREFIX, value: string): boolean {
  const prefix = MCP_TOKEN_PREFIX[kind];
  return value.startsWith(prefix) && MCP_SECRET_BODY.test(value.slice(prefix.length));
}

export function bearerToken(headers: IncomingHttpHeaders): string | null {
  return BEARER.exec(headers.authorization ?? '')?.[1] ?? null;
}

/**
 * Whose request limit a call counts toward. Hosted assistants call for many people from the same few
 * addresses, so well-formed credentials are counted rather than the address. Runs before the
 * credential is checked; malformed values fall back to the caller address so bogus headers cannot
 * allocate unbounded rate-limit buckets.
 */
export function mcpRateLimitTracker(request: Record<string, unknown>): string {
  const { headers, ip } = request as { headers: IncomingHttpHeaders; ip?: string };
  const fromHeader = typeof headers['x-api-key'] === 'string' ? headers['x-api-key'].trim() : null;
  const candidate = fromHeader || bearerToken(headers);
  if (!candidate || (!hasValidApiKeyChecksum(candidate) && !isMcpSecret('access', candidate))) {
    return `ip:${ip ?? 'unknown'}`;
  }
  return `credential:${createHash('sha256').update(candidate).digest('hex')}`;
}
