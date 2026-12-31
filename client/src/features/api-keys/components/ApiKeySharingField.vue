<script setup lang="ts">
import { useId } from 'vue'
import { useI18n } from 'vue-i18n'

const model = defineModel<boolean>({ required: true })

const { t } = useI18n()
const hintId = `api-key-sharing-${useId()}`
</script>

<template>
  <label class="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted p-3">
    <input v-model="model" type="checkbox" :aria-describedby="hintId" class="mt-0.5 size-4 shrink-0 rounded-xs accent-primary" />
    <span>
      <span class="block text-sm font-medium text-foreground">{{ t('mcp.sharing.label') }}</span>
      <span :id="hintId" class="settings-hint block">{{ t('mcp.sharing.hint') }}</span>
    </span>
  </label>
</template>
