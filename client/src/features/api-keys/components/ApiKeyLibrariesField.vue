<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatNumber } from '@/i18n/formatters'

const props = defineProps<{
  /** Groups the radio buttons, so it must be unique on the page. */
  name: string
  libraries: readonly { id: number; name: string }[]
  allLabel: string
  /** True when a limit is not allowed. */
  allOnly?: boolean
}>()

/** The only libraries allowed, or null for all of them. An empty list means none are chosen yet, which is not valid. */
const model = defineModel<number[] | null>({ required: true })

const { t } = useI18n()

const mode = computed({
  get: () => (model.value === null ? 'all' : 'some'),
  set: (value: 'all' | 'some') => {
    model.value = value === 'all' ? null : []
  },
})

const selectedSummary = computed(() =>
  t('apiKeys.create.librariesSelected', { count: model.value?.length ?? 0, total: formatNumber(props.libraries.length) }),
)

function toggleLibrary(libraryId: number) {
  const selected = model.value ?? []
  model.value = selected.includes(libraryId) ? selected.filter((id) => id !== libraryId) : [...selected, libraryId]
}
</script>

<template>
  <fieldset class="space-y-2">
    <legend class="settings-label">{{ t('apiKeys.create.libraries') }}</legend>
    <div class="space-y-1.5">
      <label class="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
        <input v-model="mode" type="radio" :name="name" value="all" class="size-4 accent-primary" />
        {{ allLabel }}
      </label>
      <label
        class="flex items-center gap-2.5 text-sm"
        :class="allOnly ? 'cursor-not-allowed text-muted-foreground' : 'cursor-pointer text-foreground'"
      >
        <input v-model="mode" type="radio" :name="name" value="some" :disabled="allOnly || libraries.length === 0" class="size-4 accent-primary" />
        {{ t('apiKeys.create.librariesSome') }}
      </label>
    </div>
    <div v-if="model !== null" class="space-y-1.5 ps-6">
      <div class="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border bg-background p-2">
        <label
          v-for="library in libraries"
          :key="library.id"
          class="flex cursor-pointer items-center gap-2.5 rounded-xs px-1.5 py-1 text-sm text-foreground hover:bg-muted focus-within:ring-2 focus-within:ring-ring"
        >
          <input
            type="checkbox"
            :checked="model.includes(library.id)"
            class="size-4 shrink-0 rounded-xs accent-primary"
            @change="toggleLibrary(library.id)"
          />
          <span class="min-w-0 truncate">{{ library.name }}</span>
        </label>
      </div>
      <p class="settings-hint" :class="model.length > 0 ? '' : 'text-destructive'">
        {{ model.length > 0 ? selectedSummary : t('apiKeys.create.librariesRequired') }}
      </p>
    </div>
  </fieldset>
</template>
