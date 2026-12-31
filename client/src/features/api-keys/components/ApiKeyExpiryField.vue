<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { ExpiryChoice } from '../lib/api-key-options'

defineProps<{
  /** Groups the radio buttons, so it must be unique on the page. */
  name: string
  choices: readonly ExpiryChoice[]
  maxLifetimeDays: number | null
}>()

const model = defineModel<string>({ required: true })

const { t } = useI18n()

function expiryLabel(choice: ExpiryChoice): string {
  return choice.days === null ? t('apiKeys.expiry.never') : t('apiKeys.expiry.days', { count: choice.days })
}
</script>

<template>
  <fieldset class="space-y-2">
    <legend class="settings-label">{{ t('apiKeys.create.expiry') }}</legend>
    <div class="flex flex-wrap gap-2">
      <label
        v-for="choice in choices"
        :key="choice.id"
        class="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors focus-within:ring-2 focus-within:ring-ring"
        :class="model === choice.id ? 'border-primary/50 bg-primary/10 text-primary' : 'border-border text-foreground hover:bg-muted'"
      >
        <input v-model="model" type="radio" :name="name" :value="choice.id" class="size-4 accent-primary" />
        {{ expiryLabel(choice) }}
      </label>
    </div>
    <p v-if="maxLifetimeDays !== null" class="settings-hint">{{ t('apiKeys.create.expiryCapped', { count: maxLifetimeDays }) }}</p>
  </fieldset>
</template>
