<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { CircleAlert, TriangleAlert } from '@lucide/vue'
import { Permission } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ApiKeyExpiryField from '@/features/api-keys/components/ApiKeyExpiryField.vue'
import ApiKeyLibrariesField from '@/features/api-keys/components/ApiKeyLibrariesField.vue'
import ApiKeySharingField from '@/features/api-keys/components/ApiKeySharingField.vue'
import { useApiKeys } from '@/features/api-keys/composables/useApiKeys'
import { defaultExpiryChoice, expiryChoices } from '@/features/api-keys/lib/api-key-options'
import AuthAlert from '@/features/auth/components/AuthAlert.vue'
import AuthShell from '@/features/auth/components/AuthShell.vue'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { useMcpAuthorization } from './composables/useMcpAuthorization'
import { authorizationRequest } from './lib/mcp-connection'

const { t } = useI18n()
const request = authorizationRequest(useRoute().query)
const { user } = useAuth()
const { hasPermission } = usePermissions()
const { libraries, fetchLibraries } = useLibraries()
const { settings: keySettings, error: settingsError, loadSettings } = useApiKeys()
const { preview, loading, approving, error, load, approve, refuse } = useMcpAuthorization(request)

const permitted = computed(() => hasPermission(Permission.ApiKeys))
const blocked = computed(() => {
  if (!request) return t('mcp.authorize.incomplete')
  return permitted.value ? null : t('mcp.authorize.notPermitted')
})

const sharePersonal = ref(false)
const libraryIds = ref<number[] | null>(null)
const expiryId = ref('')

const choices = computed(() => expiryChoices(keySettings.value?.maxLifetimeDays ?? null))
const libraryOptions = computed(() => libraries.value.map((library) => ({ id: library.id, name: library.name })))
const canApprove = computed(() => keySettings.value !== null && !approving.value && (libraryIds.value === null || libraryIds.value.length > 0))
const heading = computed(() => (preview.value ? t('mcp.authorize.title', { name: preview.value.clientName }) : t('mcp.authorize.loadingTitle')))

watch(choices, (next) => (expiryId.value = defaultExpiryChoice(next)), { immediate: true })

function handleSubmit() {
  if (!canApprove.value) return
  void approve({
    sharePersonal: sharePersonal.value,
    libraryIds: libraryIds.value,
    expiresInDays: choices.value.find((choice) => choice.id === expiryId.value)?.request,
  })
}

onMounted(() => {
  if (blocked.value) return
  void Promise.all([load(), loadSettings(), fetchLibraries()])
})
</script>

<template>
  <AuthShell wide :heading="heading" :description="user ? t('mcp.authorize.description', { username: user.username }) : undefined">
    <div class="flex flex-col gap-4">
      <AuthAlert v-if="blocked" :icon="CircleAlert">{{ blocked }}</AuthAlert>
      <p v-else-if="loading" role="status" class="text-sm text-muted-foreground">{{ t('common.loading') }}</p>

      <form v-else-if="preview" class="flex flex-col gap-5" @submit.prevent="handleSubmit">
        <div class="space-y-1 text-sm">
          <p class="break-words text-foreground">{{ t('mcp.authorize.verified', { host: preview.clientHost }) }}</p>
          <p class="break-words text-muted-foreground">{{ t('mcp.authorize.returnsTo', { host: preview.redirectHost }) }}</p>
        </div>

        <p
          v-if="preview.redirectIsLocal"
          role="note"
          class="flex items-start gap-2 rounded-lg border border-[var(--pill-warning)]/40 bg-[var(--pill-warning)]/10 px-3 py-2 text-sm text-[var(--pill-warning)]"
          data-testid="mcp-local-warning"
        >
          <TriangleAlert :size="16" class="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{{ t('mcp.authorize.local') }}</span>
        </p>

        <p class="text-sm text-foreground">{{ t('mcp.authorize.scope') }}</p>

        <ApiKeySharingField v-model="sharePersonal" />
        <ApiKeyLibrariesField v-model="libraryIds" name="mcp-libraries" :libraries="libraryOptions" :all-label="t('apiKeys.create.librariesAll')" />
        <ApiKeyExpiryField v-model="expiryId" name="mcp-expiry" :choices="choices" :max-lifetime-days="keySettings?.maxLifetimeDays ?? null" />

        <AuthAlert v-if="error || settingsError" :icon="CircleAlert">{{ error ?? settingsError }}</AuthAlert>

        <div class="flex flex-wrap gap-2">
          <Button type="submit" class="flex-1" :disabled="!canApprove">
            {{ approving ? t('mcp.authorize.approving') : t('mcp.authorize.approve') }}
          </Button>
          <Button type="button" variant="outline" class="flex-1" :disabled="approving" @click="refuse">{{ t('mcp.authorize.refuse') }}</Button>
        </div>
        <p class="settings-hint">{{ t('mcp.authorize.revokeHint') }}</p>
      </form>

      <AuthAlert v-else-if="error" :icon="CircleAlert">{{ error }}</AuthAlert>
    </div>
  </AuthShell>
</template>
