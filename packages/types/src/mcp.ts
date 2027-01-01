/** What any signed-in user may know about the MCP server. */
export interface McpSettings {
  enabled: boolean;
  /** False when API keys are disabled server-wide, which also stops MCP keys and connected apps. */
  apiKeysEnabled: boolean;
  /** The address an MCP client connects to. */
  url: string;
  /** False when the address is not https, which hosted assistants cannot reach. */
  secure: boolean;
}

export interface UpdateMcpSettingsRequest {
  enabled: boolean;
}

/** The OAuth parameters an app sends the browser to the consent page with. */
export interface McpAuthorizationRequest {
  clientId: string;
  redirectUri: string;
  responseType: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  state?: string;
  scope?: string;
  resource?: string;
}

/** What the consent page shows before the person decides. */
export interface McpAuthorizationPreview {
  /** The name the app gives itself. Not verified. */
  clientName: string;
  /** The host that published the app's details, which is verified. */
  clientHost: string;
  /** Where the person is sent after approving. */
  redirectHost: string;
  /** True when that is a program on their own device, which any local program could be. */
  redirectIsLocal: boolean;
  /** Where to send the browser when the person refuses. */
  refuseTo: string;
}

export interface ApproveMcpAuthorizationRequest extends McpAuthorizationRequest {
  sharePersonal?: boolean;
  /** Omitted or null means every library the person can see. */
  libraryIds?: number[] | null;
  /** One of `API_KEY_EXPIRY_PRESETS`. Omitted means the default lifetime. */
  expiresInDays?: number | null;
}

/** Where the consent page sends the browser next. */
export interface McpAuthorizationRedirect {
  redirectTo: string;
}

export const MCP_ERROR_CODES = ["MCP_DISABLED", "MCP_CLIENT_INVALID", "MCP_REQUEST_INVALID"] as const;
export type McpErrorCode = (typeof MCP_ERROR_CODES)[number];
