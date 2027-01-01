import { ref } from 'vue'
import type { McpSettings, UpdateMcpSettingsRequest } from '@bookorbit/types'
import { apiJson, errorMessage, jsonBody } from '@/lib/api-json'

const SETTINGS_PATH = '/api/v1/mcp/settings'

export function useMcpSettings() {
  const settings = ref<McpSettings | null>(null)
  const loading = ref(false)
  const saving = ref(false)
  const error = ref<string | null>(null)

  async function load(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      settings.value = await apiJson<McpSettings>(SETTINGS_PATH, undefined, 'mcp.errors.load')
    } catch (reason) {
      error.value = errorMessage(reason, 'mcp.errors.load')
    } finally {
      loading.value = false
    }
  }

  async function setEnabled(enabled: boolean): Promise<boolean> {
    const previous = settings.value
    if (!previous || saving.value) return false
    const request: UpdateMcpSettingsRequest = { enabled }
    settings.value = { ...previous, enabled }
    saving.value = true
    error.value = null
    try {
      settings.value = await apiJson<McpSettings>(SETTINGS_PATH, jsonBody('PUT', request), 'mcp.errors.save')
      return true
    } catch (reason) {
      settings.value = previous
      error.value = errorMessage(reason, 'mcp.errors.save')
      return false
    } finally {
      saving.value = false
    }
  }

  return { settings, loading, saving, error, load, setEnabled }
}
