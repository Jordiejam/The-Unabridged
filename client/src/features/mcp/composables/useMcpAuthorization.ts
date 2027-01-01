import { ref } from 'vue'
import type { ApproveMcpAuthorizationRequest, McpAuthorizationPreview, McpAuthorizationRedirect, McpAuthorizationRequest } from '@bookorbit/types'
import { apiJson, errorMessage, jsonBody } from '@/lib/api-json'

type Grant = Omit<ApproveMcpAuthorizationRequest, keyof McpAuthorizationRequest>

/** One app's request to connect: who is asking, and the person's answer. */
export function useMcpAuthorization(request: McpAuthorizationRequest | null) {
  const preview = ref<McpAuthorizationPreview | null>(null)
  const loading = ref(false)
  const approving = ref(false)
  const error = ref<string | null>(null)

  async function load(): Promise<void> {
    if (!request) return
    loading.value = true
    try {
      preview.value = await apiJson<McpAuthorizationPreview>('/api/v1/mcp/authorization/preview', jsonBody('POST', request), 'mcp.errors.preview')
    } catch (reason) {
      error.value = errorMessage(reason, 'mcp.errors.preview')
    } finally {
      loading.value = false
    }
  }

  /** Stays `approving` on success, because the browser is about to leave the page. */
  async function approve(grant: Grant): Promise<void> {
    if (!request || approving.value) return
    approving.value = true
    error.value = null
    try {
      const payload: ApproveMcpAuthorizationRequest = { ...request, ...grant }
      const { redirectTo } = await apiJson<McpAuthorizationRedirect>(
        '/api/v1/mcp/authorization/approve',
        jsonBody('POST', payload),
        'mcp.errors.approve',
      )
      window.location.assign(redirectTo)
    } catch (reason) {
      error.value = errorMessage(reason, 'mcp.errors.approve')
      approving.value = false
    }
  }

  function refuse(): void {
    if (preview.value && !approving.value) window.location.assign(preview.value.refuseTo)
  }

  return { preview, loading, approving, error, load, approve, refuse }
}
