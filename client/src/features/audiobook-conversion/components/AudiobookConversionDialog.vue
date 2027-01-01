<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2 } from '@lucide/vue'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import {
  AUDIOBOOK_CONVERSION_BITRATES_KBPS,
  AUDIOBOOK_CONVERSION_FREE_SPACE_MARGIN_BYTES,
  type AudiobookConversionBitrate,
  type AudiobookConversionBlocker,
  type AudiobookConversionMethod,
  type AudiobookConversionPreview,
  type StartAudiobookConversionRequest,
} from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { formatBytes } from '@/lib/formatting'

const SPACE_BLOCKERS = new Set<AudiobookConversionBlocker>(['insufficient_work_space', 'insufficient_library_space'])

const props = defineProps<{
  open: boolean
  /** Null while it loads. */
  preview: AudiobookConversionPreview | null
  loadFailed: boolean
  busy: boolean
  errorKey: string | null
}>()
const emit = defineEmits<{ close: []; start: [request: StartAudiobookConversionRequest] }>()

const { t } = useI18n()
const ids = useId()
const method = ref<AudiobookConversionMethod>('encode')
const bitrateKbps = ref<AudiobookConversionBitrate>(64)
const channels = ref<1 | 2>(2)

watch(
  () => props.preview,
  (preview) => {
    if (!preview) return
    method.value = preview.canCopy ? 'copy' : 'encode'
    bitrateKbps.value = preview.defaultBitrateKbps
    channels.value = preview.defaultChannels
  },
  { immediate: true },
)

const estimatedBytes = computed(() => {
  if (!props.preview) return 0
  return method.value === 'copy' ? props.preview.sourceBytes : (props.preview.totalDurationMs / 1000) * bitrateKbps.value * 125
})
const staticBlockers = computed(() => (props.preview ? props.preview.blockers.filter((blocker) => !SPACE_BLOCKERS.has(blocker)) : []))
const spaceBlockers = computed<AudiobookConversionBlocker[]>(() => {
  if (!props.preview || staticBlockers.value.length > 0) return []
  const blockers: AudiobookConversionBlocker[] = []
  if (props.preview.workFreeBytes < estimatedBytes.value * 2 + AUDIOBOOK_CONVERSION_FREE_SPACE_MARGIN_BYTES) {
    blockers.push('insufficient_work_space')
  }
  if (props.preview.libraryFreeBytes < estimatedBytes.value + AUDIOBOOK_CONVERSION_FREE_SPACE_MARGIN_BYTES) {
    blockers.push('insufficient_library_space')
  }
  return blockers
})
const canConfigure = computed(() => props.preview !== null && staticBlockers.value.length === 0)
const convertible = computed(() => canConfigure.value && spaceBlockers.value.length === 0)
const facts = computed(() => {
  const preview = props.preview
  if (!preview) return []
  return [
    {
      label: t('book.detail.files.conversion.dialog.now'),
      value: t('book.detail.files.conversion.dialog.nowValue', { count: preview.tracks.length, size: formatBytes(preview.sourceBytes) }),
    },
    {
      label: t('book.detail.files.conversion.dialog.after'),
      value: t('book.detail.files.conversion.dialog.afterValue', { name: preview.outputName, size: formatBytes(estimatedBytes.value) }),
    },
    {
      label: t('book.detail.files.conversion.dialog.chapters'),
      value: t(`book.detail.files.conversion.dialog.chaptersFrom.${preview.chapterSource}`, { count: preview.chapterCount }),
    },
  ]
})
const methods: AudiobookConversionMethod[] = ['copy', 'encode']

function handleOpenChange(open: boolean) {
  if (!open) emit('close')
}

function handleClose() {
  emit('close')
}

function handleStart() {
  emit('start', { method: method.value, bitrateKbps: bitrateKbps.value, channels: channels.value })
}
</script>

<template>
  <DialogRoot :open="open" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        class="fixed inset-x-0 bottom-0 z-[70] flex max-h-[92dvh] flex-col rounded-t-2xl border border-border bg-card shadow-xl focus-visible:outline-none sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-[min(32rem,calc(100%-2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl"
      >
        <header class="shrink-0 border-b border-border px-5 py-4">
          <DialogTitle class="text-base font-semibold text-foreground">{{ t('book.detail.files.conversion.dialog.title') }}</DialogTitle>
          <DialogDescription class="mt-1 text-sm text-muted-foreground">{{ t('book.detail.files.conversion.dialog.description') }}</DialogDescription>
        </header>

        <div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <p v-if="loadFailed" role="alert" class="text-sm text-destructive">{{ t('book.detail.files.conversion.errors.preview') }}</p>
          <p v-else-if="!preview" class="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {{ t('book.detail.files.conversion.dialog.checking') }}
          </p>
          <ul v-else-if="!canConfigure" class="space-y-1.5 text-sm text-foreground" data-test="conversion-blockers">
            <li v-for="blocker in staticBlockers" :key="blocker">{{ t(`book.detail.files.conversion.reasons.${blocker}`) }}</li>
          </ul>
          <template v-else>
            <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
              <template v-for="fact in facts" :key="fact.label">
                <dt class="text-muted-foreground">{{ fact.label }}</dt>
                <dd class="break-words text-foreground">{{ fact.value }}</dd>
              </template>
            </dl>

            <fieldset v-if="preview.canCopy" class="grid gap-1.5">
              <legend class="mb-1.5 text-sm font-semibold text-foreground">{{ t('book.detail.files.conversion.dialog.method') }}</legend>
              <label
                v-for="option in methods"
                :key="option"
                class="flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors"
                :class="method === option ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted'"
              >
                <input v-model="method" type="radio" :name="`${ids}-method`" :value="option" class="mt-0.5 size-4 shrink-0 accent-primary" />
                <span>
                  <span class="block text-sm text-foreground">{{ t(`book.detail.files.conversion.dialog.methods.${option}.label`) }}</span>
                  <span class="block text-xs text-muted-foreground">{{ t(`book.detail.files.conversion.dialog.methods.${option}.hint`) }}</span>
                </span>
              </label>
            </fieldset>

            <div v-if="method === 'encode'" class="grid grid-cols-2 gap-3">
              <label class="text-sm font-medium text-foreground">
                {{ t('book.detail.files.conversion.dialog.quality') }}
                <select
                  v-model.number="bitrateKbps"
                  class="mt-1.5 block h-10 w-full rounded-md border border-input bg-background px-2.5 text-base font-normal sm:text-sm"
                  data-test="conversion-bitrate"
                >
                  <option v-for="rate in AUDIOBOOK_CONVERSION_BITRATES_KBPS" :key="rate" :value="rate">
                    {{ t('book.detail.files.conversion.dialog.kbps', { rate }) }}
                  </option>
                </select>
              </label>
              <label class="text-sm font-medium text-foreground">
                {{ t('book.detail.files.conversion.dialog.sound') }}
                <select
                  v-model.number="channels"
                  class="mt-1.5 block h-10 w-full rounded-md border border-input bg-background px-2.5 text-base font-normal sm:text-sm"
                >
                  <option :value="1">{{ t('book.detail.files.conversion.dialog.mono') }}</option>
                  <option :value="2">{{ t('book.detail.files.conversion.dialog.stereo') }}</option>
                </select>
              </label>
            </div>

            <ul v-if="spaceBlockers.length > 0" role="alert" class="space-y-1 text-sm text-destructive" data-test="conversion-blockers">
              <li v-for="blocker in spaceBlockers" :key="blocker">{{ t(`book.detail.files.conversion.reasons.${blocker}`) }}</li>
            </ul>
            <p class="text-xs leading-relaxed text-muted-foreground">{{ t('book.detail.files.conversion.dialog.safety') }}</p>
          </template>
          <p v-if="errorKey" role="alert" class="text-sm text-destructive">{{ t(errorKey) }}</p>
        </div>

        <footer class="flex shrink-0 justify-end gap-2 border-t border-border px-5 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3">
          <Button variant="outline" :disabled="busy" @click="handleClose">{{ t('common.cancel') }}</Button>
          <Button :disabled="!convertible || busy" data-test="conversion-start" @click="handleStart">
            <Loader2 v-if="busy" class="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {{ t('book.detail.files.conversion.open') }}
          </Button>
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
