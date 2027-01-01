import type { McpAuthorizationRequest } from '@bookorbit/types'
import type { LocationQuery } from 'vue-router'

/** The Claude Code command that adds this server, either with a key or signing in later. */
export function mcpAddCommand(url: string, withKey: boolean): string {
  const command = `claude mcp add --transport http bookorbit ${url}`
  return withKey ? `${command} --header "Authorization: Bearer $BOOKORBIT_API_KEY"` : command
}

/** The OAuth parameters in the page's address, or null when a required one is missing or repeated. */
export function authorizationRequest(query: LocationQuery): McpAuthorizationRequest | null {
  const read = (name: string) => {
    const value = query[name]
    return typeof value === 'string' && value ? value : undefined
  }
  const clientId = read('client_id')
  const redirectUri = read('redirect_uri')
  const responseType = read('response_type')
  const codeChallenge = read('code_challenge')
  const codeChallengeMethod = read('code_challenge_method')
  if (!clientId || !redirectUri || !responseType || !codeChallenge || !codeChallengeMethod) return null
  return {
    clientId,
    redirectUri,
    responseType,
    codeChallenge,
    codeChallengeMethod,
    state: read('state'),
    scope: read('scope'),
    resource: read('resource'),
  }
}
