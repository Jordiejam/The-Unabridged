import { z } from 'zod';

import type { RequestUser } from '../../common/types/request-user';
import { MCP_DEFAULT_PAGE_SIZE, MCP_MAX_PAGE_SIZE } from './mcp.constants';

export interface McpToolResult {
  /** What the assistant receives, as JSON. */
  data: Record<string, unknown>;
  /** How many records it holds, for the log. */
  count: number;
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  run: (args: Record<string, unknown>, user: RequestUser) => Promise<McpToolResult>;
}

interface McpToolDefinition<Input extends z.ZodObject> extends Omit<McpTool, 'input' | 'run'> {
  input: Input;
  run: (args: z.output<Input>, user: RequestUser) => Promise<McpToolResult>;
}

/** Ties a tool's arguments to its schema, which the MCP server checks before `run` is called. */
export function defineTool<Input extends z.ZodObject>(tool: McpToolDefinition<Input>): McpTool {
  return tool as unknown as McpTool;
}

/** Tools an assistant can call. `sharePersonal` decides whether ratings, reviews and bookmarks exist at all. */
export interface McpToolGroup {
  tools(sharePersonal: boolean): McpTool[];
}

export const bookIdInput = z.number().int().min(1).max(2_147_483_647).describe('The book id, from another tool');

export const dayInput = z.iso.date().refine((day) => day >= '1000-01-01' && day < '9999-01-01', 'Date out of range');

export const pageInput = {
  page: z.number().int().min(1).max(10_000).default(1).describe('Page number, starting at 1'),
  pageSize: z.number().int().min(1).max(MCP_MAX_PAGE_SIZE).default(MCP_DEFAULT_PAGE_SIZE).describe('Results per page'),
};

export function pageInfo(page: number, pageSize: number, total: number) {
  return { page, pageSize, total, hasMore: page * pageSize < total };
}

/** Long text is cut, and says so, instead of filling the assistant's context. */
export function clip(text: string | null | undefined, max: number): string | null {
  if (!text) return null;
  return text.length <= max ? text : `${text.slice(0, max)}... [cut, ${text.length} characters in all]`;
}
