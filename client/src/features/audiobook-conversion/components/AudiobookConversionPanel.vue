<script setup lang="ts">
import { computed, ref, toRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleAlert, CircleCheck, FileAudio, Loader2 } from '@lucide/vue'
import type { StartAudiobookConversionRequest } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { formatPercent } from '@/i18n/formatters'
import { formatBytes } from '@/lib/formatting'
import { useAudiobookConversion } from '../composables/useAudiobookConversion'
import AudiobookConversionDialog from './AudiobookConversionDialog.vue'

const props = defineProps<{
  bookId: number
  /** The book's audio files, when they are parts of one recording; fewer than two leaves nothing to convert. */
  trackCount: number
  canConvert: boolean
  canDeleteOriginals: boolean
}>()
const emit = defineEmits<{ filesChanged: [] }>()

const { t, te } = useI18n()
const headingId = useId()
const { job, active, preview, previewFailed, action, errorKey, loadPreview, start, cancel, restore, deleteOriginals } = useAudiobookConversion({
  bookId: toRef(props, 'bookId'),
  enabled: toRef(props, 'canConvert'),
  onFilesChanged: () => emit('filesChanged'),
})

const dialogOpen = ref(false)
const confirming = ref<'restore' | 'deleteOriginals' | null>(null)

const originalsKept = computed(() => job.value?.archivedBytes != null)
const failed = computed(() => job.value?.status === 'failed')
const offered = computed(() => props.trackCount > 1 && !active.value && !originalsKept.value)
const shown = computed(() => props.canConvert && (active.value || originalsKept.value || offered.value))
const cancellable = computed(() => active.value && job.value?.phase !== 'replacing')

const title = computed(() => {
  if (active.value) return t(`book.detail.files.conversion.phases.${job.value?.phase ?? job.value?.status}`)
  if (originalsKept.value) return t('book.detail.files.conversion.doneTitle')
  if (failed.value) return t('book.detail.files.conversion.failedTitle')
  return t('book.detail.files.conversion.offerTitle', { count: props.trackCount })
})

const description = computed(() => {
  if (active.value) return t('book.detail.files.conversion.runningDescription')
  if (originalsKept.value) {
    return t('book.detail.files.conversion.doneDescription', { count: job.value?.trackCount ?? 0, size: formatBytes(job.value?.archivedBytes ?? 0) })
  }
  if (failed.value) {
    const reason = `book.detail.files.conversion.reasons.${job.value?.errorCode}`
    return t(te(reason) ? reason : 'book.detail.files.conversion.reasons.conversion_failed')
  }
  return t('book.detail.files.conversion.offerDescription')
})

const progress = computed(() => (active.value && job.value?.percent != null ? job.value.percent / 100 : null))

function openDialog() {
  dialogOpen.value = true
  void loadPreview()
}

function closeDialog() {
  if (action.value !== 'start') dialogOpen.value = false
}

async function handleStart(request: StartAudiobookConversionRequest) {
  if (await start(request)) dialogOpen.value = false
}

function askRestore() {
  confirming.value = 'restore'
}

function askDeleteOriginals() {
  confirming.value = 'deleteOriginals'
}

function closeConfirm() {
  confirming.value = null
}

async function handleConfirm() {
  if (confirming.value === 'restore') await restore()
  else await deleteOriginals()
  confirming.value = null
}
</script>

<template>
  <section
    v-if="shown"
    class="shrink-0 rounded-xl border border-border bg-card px-3.5 py-3"
    :aria-labelledby="headingId"
    data-test="conversion-panel"
  >
    <div class="flex flex-wrap items-center gap-x-3 gap-y-2.5">
      <Loader2 v-if="active" class="size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
      <CircleCheck v-else-if="originalsKept" class="size-4 shrink-0 text-success" aria-hidden="true" />
      <CircleAlert v-else-if="failed" class="size-4 shrink-0 text-destructive" aria-hidden="true" />
      <FileAudio v-else class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div class="min-w-48 flex-1" aria-live="polite">
        <h3 :id="headingId" class="text-sm font-semibold text-foreground">{{ title }}</h3>
        <p class="text-xs leading-relaxed text-muted-foreground">{{ description }}</p>
      </div>
      <span v-if="progress !== null" class="text-sm font-semibold tabular-nums text-foreground">{{ formatPercent(progress) }}</span>
      <div class="flex flex-wrap gap-2">
        <Button v-if="offered" variant="outline" size="sm" data-test="conversion-open" @click="openDialog">
          {{ failed ? t('book.detail.files.conversion.tryAgain') : t('book.detail.files.conversion.open') }}
        </Button>
        <Button v-if="cancellable" variant="outline" size="sm" :disabled="action !== null" data-test="conversion-cancel" @click="cancel">
          {{ t('common.cancel') }}
        </Button>
        <Button v-if="job?.canRestore" variant="outline" size="sm" :disabled="action !== null" data-test="conversion-restore" @click="askRestore">
          {{ t('book.detail.files.conversion.restore') }}
        </Button>
        <Button
          v-if="originalsKept && canDeleteOriginals"
          variant="outline"
          size="sm"
          :disabled="action !== null"
          data-test="conversion-delete-originals"
          @click="askDeleteOriginals"
        >
          {{ t('book.detail.files.conversion.deleteOriginals') }}
        </Button>
      </div>
    </div>
    <div
      v-if="progress !== null"
      class="mt-3 h-1.5 overflow-hidden rounded-full bg-muted"
      role="progressbar"
      :aria-labelledby="headingId"
      :aria-valuenow="job?.percent ?? 0"
      aria-valuemin="0"
      aria-valuemax="100"
    >
      <span
        class="block h-full rounded-full bg-primary transition-[width] duration-500 motion-reduce:transition-none"
        :style="{ width: `${job?.percent}%` }"
      />
    </div>
    <p v-if="errorKey && !dialogOpen" role="alert" class="mt-2 text-xs text-destructive">{{ t(errorKey) }}</p>

    <AudiobookConversionDialog
      :open="dialogOpen"
      :preview="preview"
      :load-failed="previewFailed"
      :busy="action === 'start'"
      :error-key="errorKey"
      @close="closeDialog"
      @start="handleStart"
    />
    <ConfirmDialog
      :open="confirming !== null"
      :title="t(`book.detail.files.conversion.confirm.${confirming ?? 'restore'}.title`)"
      :description="t(`book.detail.files.conversion.confirm.${confirming ?? 'restore'}.description`)"
      :confirm-label="t(`book.detail.files.conversion.${confirming ?? 'restore'}`)"
      :destructive="confirming === 'deleteOriginals'"
      :busy="action !== null"
      @confirm="handleConfirm"
      @cancel="closeConfirm"
    />
  </section>
</template>
