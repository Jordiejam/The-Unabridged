import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import {
  AUDIOBOOK_CONVERSION_BLOCKERS,
  type AudiobookConversionJob,
  type AudiobookConversionPreview,
  type AudiobookConversionState,
  type StartAudiobookConversionRequest,
} from '@bookorbit/types'
import { api } from '@/lib/api'

export const CONVERSION_POLL_INTERVAL_MS = 3_000

export type ConversionAction = 'start' | 'cancel' | 'restore' | 'deleteOriginals'

const ERRORS = 'book.detail.files.conversion.errors'

export type UseAudiobookConversionOptions = {
  bookId: Ref<number>
  /** Permission-backed: nothing is fetched while this is false. */
  enabled: Ref<boolean>
  /** Called when the book's files changed: a conversion finished while the page watched, or was undone. */
  onFilesChanged: () => void
}

function isActive(job: AudiobookConversionJob | null): boolean {
  return job?.status === 'queued' || job?.status === 'processing'
}

/** The server's reason when it gave one of ours, else what failed. */
async function errorKeyOf(response: Response, action: ConversionAction): Promise<string> {
  const body = (await response.json().catch(() => null)) as { errorCode?: unknown } | null
  if (AUDIOBOOK_CONVERSION_BLOCKERS.some((blocker) => blocker === body?.errorCode)) return `book.detail.files.conversion.reasons.${body?.errorCode}`
  if (body?.errorCode === 'LIBRARY_BUSY') return `${ERRORS}.libraryBusy`
  if (body?.errorCode === 'ORIGINALS_UNAVAILABLE') return `${ERRORS}.originalsUnavailable`
  if (body?.errorCode === 'PATH_TAKEN') return `${ERRORS}.pathTaken`
  if (response.status === 403) return `${ERRORS}.forbidden`
  return `${ERRORS}.${action}`
}

export function useAudiobookConversion({ bookId, enabled, onFilesChanged }: UseAudiobookConversionOptions) {
  const job = shallowRef<AudiobookConversionJob | null>(null)
  const preview = shallowRef<AudiobookConversionPreview | null>(null)
  const previewFailed = ref(false)
  const action = ref<ConversionAction | null>(null)
  const errorKey = ref<string | null>(null)
  const active = computed(() => isActive(job.value))

  /** Moves on with the book, so an answer about the previous one is dropped. */
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | null = null

  const url = (path = '') => `/api/v1/books/${bookId.value}/audiobook-conversion${path}`

  function stopPolling(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  function applyJob(next: AudiobookConversionJob | null): void {
    const finished = isActive(job.value) && next?.id === job.value?.id && next?.status === 'completed'
    job.value = next
    stopPolling()
    if (isActive(next)) timer = setTimeout(refresh, CONVERSION_POLL_INTERVAL_MS)
    if (finished) onFilesChanged()
  }

  async function refresh(): Promise<void> {
    const current = generation
    try {
      const response = await api(url())
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const state = (await response.json()) as AudiobookConversionState
      if (current === generation) applyJob(state.job)
    } catch {
      // Only a running job is worth asking about again; the next visit loads the rest.
      if (current === generation && active.value) timer = setTimeout(refresh, CONVERSION_POLL_INTERVAL_MS)
    }
  }

  async function loadPreview(): Promise<void> {
    const current = generation
    preview.value = null
    previewFailed.value = false
    errorKey.value = null
    try {
      const response = await api(url('/preview'))
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const result = (await response.json()) as AudiobookConversionPreview
      if (current === generation) preview.value = result
    } catch {
      if (current === generation) previewFailed.value = true
    }
  }

  async function send(name: ConversionAction, path: string, init: RequestInit): Promise<boolean> {
    if (action.value !== null) return false
    const current = generation
    action.value = name
    errorKey.value = null
    try {
      const response = await api(url(path), init)
      if (current !== generation) return false
      if (!response.ok) {
        const key = await errorKeyOf(response, name)
        if (current === generation) errorKey.value = key
        return false
      }
      const next = (await response.json()) as AudiobookConversionJob
      if (current !== generation) return false
      applyJob(next)
      return true
    } catch {
      if (current === generation) errorKey.value = `${ERRORS}.${name}`
      return false
    } finally {
      if (current === generation) action.value = null
    }
  }

  function start(request: StartAudiobookConversionRequest): Promise<boolean> {
    return send('start', '', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) })
  }

  async function cancel(): Promise<void> {
    if (job.value) await send('cancel', `/${job.value.id}`, { method: 'DELETE' })
  }

  async function restore(): Promise<boolean> {
    const restored = job.value !== null && (await send('restore', `/${job.value.id}/restore`, { method: 'POST' }))
    if (restored) onFilesChanged()
    return restored
  }

  async function deleteOriginals(): Promise<boolean> {
    return job.value !== null && (await send('deleteOriginals', `/${job.value.id}/originals`, { method: 'DELETE' }))
  }

  function reset(): void {
    generation += 1
    stopPolling()
    job.value = null
    preview.value = null
    previewFailed.value = false
    action.value = null
    errorKey.value = null
  }

  watch(
    [bookId, enabled],
    () => {
      reset()
      if (enabled.value) void refresh()
    },
    { immediate: true },
  )

  onScopeDispose(reset)

  return { job, active, preview, previewFailed, action, errorKey, loadPreview, start, cancel, restore, deleteOriginals }
}
