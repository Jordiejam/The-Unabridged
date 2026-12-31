import { RequestMethod } from '@nestjs/common';

export const MCP_ROUTE = 'mcp';
export const MCP_API_PATH = `/api/v1/${MCP_ROUTE}`;
/** The page of the web app where a person approves an app. */
export const MCP_CONSENT_PATH = '/mcp/authorize';

/** OAuth clients look for these at the root of the site, so they sit outside the API prefix. */
export const PROTECTED_RESOURCE_METADATA_ROUTE = '.well-known/oauth-protected-resource';
export const AUTHORIZATION_SERVER_METADATA_ROUTE = '.well-known/oauth-authorization-server';
export const MCP_ROOT_ROUTES = [
  PROTECTED_RESOURCE_METADATA_ROUTE,
  `${PROTECTED_RESOURCE_METADATA_ROUTE}${MCP_API_PATH}`,
  AUTHORIZATION_SERVER_METADATA_ROUTE,
].map((path) => ({ path, method: RequestMethod.GET }));

export const MCP_REQUESTS_PER_MINUTE = 120;
export const MCP_MAX_PAGE_SIZE = 50;
export const MCP_DEFAULT_PAGE_SIZE = 20;
/** About 50,000 tokens: more than any capped page needs, and less than an assistant could use. */
export const MCP_MAX_RESULT_CHARS = 200_000;
