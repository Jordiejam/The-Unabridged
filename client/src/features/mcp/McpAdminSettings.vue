<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Copy, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { copyToClipboard } from '@/lib/clipboard'
import { useMcpSettings } from './composables/useMcpSettings'
import { mcpAddCommand } from './lib/mcp-connection'

const { t } = useI18n()
const { settings, loading, saving, error, load, setEnabled } = useMcpSettings()

const status = ref('')
const copyResult = ref<'copied' | 'failed' | null>(null)

const addCommand = computed(() => (settings.value ? mcpAddCommand(settings.value.url, false) : ''))

async function handleEnabledChange(enabled: boolean) {
  if (await setEnabled(enabled)) status.value = enabled ? t('mcp.admin.savedOn') : t('mcp.admin.savedOff')
}

async function handleCopy() {
  if (!settings.value) return
  copyResult.value = (await copyToClipboard(settings.value.url)) ? 'copied' : 'failed'
}

function selectAddress(event: FocusEvent) {
  ;(event.target as HTMLInputElement).select()
}

onMounted(load)
</script>

<template>
  <div class="space-y-4">
    <p role="status" aria-live="polite" class="sr-only">{{ status }}</p>
    <p v-if="error" role="alert" class="settings-error-state">{{ error }}</p>
    <p v-if="loading" role="status" class="settings-loading-state">{{ t('common.loading') }}</p>

    <template v-else-if="settings">
      <div class="settings-card">
        <div class="settings-row">
          <div class="min-w-0">
            <p id="mcp-enabled-label" class="settings-label">{{ t('mcp.admin.enabled') }}</p>
            <p id="mcp-enabled-hint" class="settings-hint settings-prose">{{ t('mcp.admin.enabledHint') }}</p>
          </div>
          <ToggleSwitch
            :model-value="settings.enabled"
            :disabled="saving"
            aria-labelledby="mcp-enabled-label"
            aria-describedby="mcp-enabled-hint"
            class="self-start md:self-auto"
            @update:model-value="handleEnabledChange"
          />
        </div>

        <div v-if="settings.enabled" class="space-y-1.5 px-4 py-3.5 md:px-5">
          <label for="mcp-address" class="settings-label block">{{ t('mcp.admin.address') }}</label>
          <div class="flex flex-wrap gap-2">
            <input
              id="mcp-address"
              :value="settings.url"
              type="text"
              readonly
              spellcheck="false"
              dir="ltr"
              aria-describedby="mcp-address-hint"
              class="input-field min-w-0 flex-1 basis-60 font-mono text-xs"
              @focus="selectAddress"
            />
            <Button type="button" variant="outline" class="shrink-0" @click="handleCopy">
              <Check v-if="copyResult === 'copied'" :size="14" aria-hidden="true" />
              <Copy v-else :size="14" aria-hidden="true" />
              {{ copyResult === 'copied' ? t('mcp.admin.copied') : t('mcp.admin.copy') }}
            </Button>
          </div>
          <p id="mcp-address-hint" class="settings-hint">{{ t('mcp.admin.addressHint') }}</p>
          <p v-if="copyResult === 'failed'" role="alert" class="text-xs text-destructive">{{ t('mcp.admin.copyFailed') }}</p>
        </div>
      </div>

      <template v-if="settings.enabled">
        <div
          v-if="!settings.apiKeysEnabled"
          class="flex gap-3 rounded-lg border border-[var(--pill-warning)]/40 bg-[var(--pill-warning)]/10 px-4 py-3 text-[var(--pill-warning)]"
          data-testid="mcp-api-keys-disabled"
        >
          <TriangleAlert :size="18" class="mt-0.5 shrink-0" aria-hidden="true" />
          <p class="text-sm">{{ t('mcp.admin.apiKeysDisabled') }}</p>
        </div>

        <div
          v-if="!settings.secure"
          class="flex gap-3 rounded-lg border border-[var(--pill-warning)]/40 bg-[var(--pill-warning)]/10 px-4 py-3 text-[var(--pill-warning)]"
          data-testid="mcp-not-secure"
        >
          <TriangleAlert :size="18" class="mt-0.5 shrink-0" aria-hidden="true" />
          <p class="text-sm">{{ t('mcp.admin.notSecure') }}</p>
        </div>

        <section class="space-y-2" aria-labelledby="mcp-connect-heading">
          <h2 id="mcp-connect-heading" class="settings-group-label">{{ t('mcp.admin.connectTitle') }}</h2>
          <ul class="settings-card text-sm text-foreground">
            <li class="px-4 py-3.5 md:px-5">
              <p class="settings-prose">{{ t('mcp.admin.connectClaude') }}</p>
            </li>
            <li class="space-y-2 px-4 py-3.5 md:px-5">
              <p class="settings-prose">{{ t('mcp.admin.connectCode') }}</p>
              <pre dir="ltr" class="overflow-x-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-xs">{{ addCommand }}</pre>
            </li>
            <li class="px-4 py-3.5 md:px-5">
              <p class="settings-prose">{{ t('mcp.admin.connectKey') }}</p>
            </li>
          </ul>
          <p class="settings-hint settings-prose">{{ t('mcp.admin.permissionHint') }}</p>
        </section>
      </template>
    </template>
  </div>
</template>
