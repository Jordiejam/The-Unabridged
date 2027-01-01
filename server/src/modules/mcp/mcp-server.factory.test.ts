import { Logger, NotFoundException } from '@nestjs/common';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod';

import type { RequestUser } from '../../common/types/request-user';
import { mcpRateLimitTracker } from './mcp-bearer';
import { McpServerFactory } from './mcp-server.factory';
import { clip, defineTool, type McpToolResult } from './mcp-tool';
import { MCP_MAX_RESULT_CHARS } from './mcp.constants';

const user = { id: 5, credential: { kind: 'api_key', keyId: 9, sharePersonal: false } } as unknown as RequestUser;

async function callTool(run: () => Promise<McpToolResult>) {
  const tool = defineTool({ name: 'probe', title: 'Probe', description: 'Probe', input: z.object({ query: z.string() }), run });
  const none = { tools: () => [] };
  const factory = new McpServerFactory({ tools: () => [tool] } as never, none as never, none as never, { version: 'test' });
  const handler = createMcpHandler(() => factory.create(user), { responseMode: 'json' });
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'probe', arguments: { query: 'secret words' } } };
  const response = await handler.fetch(new Request('http://localhost/mcp', { method: 'POST', headers, body: JSON.stringify(body) }));
  const text = await response.text();
  const json = JSON.parse(text.startsWith('{') ? text : /data: (.*)/.exec(text)![1]) as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  return { isError: json.result.isError === true, text: json.result.content[0].text };
}

describe('McpServerFactory', () => {
  const logs: string[] = [];

  beforeEach(() => {
    logs.length = 0;
    for (const level of ['log', 'warn', 'error'] as const)
      vi.spyOn(Logger.prototype, level).mockImplementation((line: string) => void logs.push(line));
  });
  afterEach(() => vi.restoreAllMocks());

  it('answers as JSON and logs the tool and key, not what was asked or answered', async () => {
    const outcome = await callTool(() => Promise.resolve({ data: { title: 'A private title' }, count: 1 }));
    expect(outcome).toEqual({ isError: false, text: '{"title":"A private title"}' });
    expect(logs.join()).toContain('tool=probe userId=5 keyId=9');
    expect(logs.join()).not.toMatch(/secret words|private title/);
  });

  it('passes on a refusal meant for the caller, and hides an unexpected failure', async () => {
    expect(await callTool(() => Promise.reject(new NotFoundException('Book 3 not found')))).toEqual({ isError: true, text: 'Book 3 not found' });
    const failure = await callTool(() => Promise.reject(new Error('relation "books" does not exist')));
    expect(failure).toMatchObject({ isError: true });
    expect(failure.text).not.toContain('relation');
  });

  it('refuses to send an answer over the size limit', async () => {
    const outcome = await callTool(() => Promise.resolve({ data: { text: 'x'.repeat(MCP_MAX_RESULT_CHARS) }, count: 1 }));
    expect(outcome.isError).toBe(true);
    expect(outcome.text.length).toBeLessThan(200);
  });
});

describe('helpers', () => {
  it('counts requests by well-formed credential without keeping it, and falls back to address otherwise', () => {
    const mcpToken = `mcp_at_${'a'.repeat(43)}`;
    const tracked = mcpRateLimitTracker({ headers: { authorization: `Bearer ${mcpToken}` }, ip: '10.0.0.1' });
    expect(tracked).toMatch(/^credential:[0-9a-f]{64}$/);
    expect(mcpRateLimitTracker({ headers: { authorization: `Bearer ${mcpToken}` }, ip: '10.0.0.2' })).toBe(tracked);
    expect(mcpRateLimitTracker({ headers: { authorization: 'Bearer bogus-token' }, ip: '10.0.0.1' })).toBe('ip:10.0.0.1');
    expect(mcpRateLimitTracker({ headers: { 'x-api-key': 'not-a-valid-key' }, ip: '10.0.0.1' })).toBe('ip:10.0.0.1');
    expect(mcpRateLimitTracker({ headers: {}, ip: '10.0.0.1' })).toBe('ip:10.0.0.1');
  });

  it('says when it cut a text', () => {
    expect(clip('short', 10)).toBe('short');
    expect(clip('', 10)).toBeNull();
    expect(clip('a long text', 6)).toContain('cut, 11 characters');
  });
});
