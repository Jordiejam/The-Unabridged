import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUDIOBOOK_CONVERSION_ERROR_CODES, AUDIOBOOK_CONVERSION_PHASES } from '@bookorbit/types'
import { i18n } from '@/i18n'
import { makeJob, makePreview } from './fixtures'
import { CONVERSION_POLL_INTERVAL_MS, useAudiobookConversion } from '../composables/useAudiobookConversion'

const api = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
vi.mock('@/lib/api', () => ({ api }))

const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as Response
const flush = () => vi.advanceTimersByTimeAsync(0)
const REQUEST = { method: 'encode', bitrateKbps: 64, channels: 2 } as const

let scope: EffectScope

function setup() {
  const bookId = ref(5)
  const enabled = ref(true)
  const onFilesChanged = vi.fn<() => void>()
  scope = effectScope()
  const conversion = scope.run(() => useAudiobookConversion({ bookId, enabled, onFilesChanged }))!
  return { ...conversion, bookId, enabled, onFilesChanged }
}

beforeEach(() => {
  vi.useFakeTimers()
  api.mockReset().mockResolvedValue(answer({ job: null }))
})

afterEach(() => {
  scope.stop()
  vi.useRealTimers()
})

describe('useAudiobookConversion', () => {
  it('asks once, and keeps asking only while a conversion runs', async () => {
    const { active, onFilesChanged } = setup()
    await flush()
    await vi.advanceTimersByTimeAsync(CONVERSION_POLL_INTERVAL_MS * 3)
    expect(api).toHaveBeenCalledTimes(1)
    expect(active.value).toBe(false)
    expect(onFilesChanged).not.toHaveBeenCalled()
  })

  it('follows a running conversion and reloads the book once it completes', async () => {
    api.mockResolvedValue(answer({ job: makeJob({ status: 'processing' }) }))
    const { job, onFilesChanged } = setup()
    await flush()
    api.mockRejectedValueOnce(new Error('offline'))
    await vi.advanceTimersByTimeAsync(CONVERSION_POLL_INTERVAL_MS)
    api.mockResolvedValue(answer({ job: makeJob({ status: 'completed' }) }))
    await vi.advanceTimersByTimeAsync(CONVERSION_POLL_INTERVAL_MS)
    expect(job.value?.status).toBe('completed')
    expect(onFilesChanged).toHaveBeenCalledTimes(1)
    const asked = api.mock.calls.length
    await vi.advanceTimersByTimeAsync(CONVERSION_POLL_INTERVAL_MS * 2)
    expect(api).toHaveBeenCalledTimes(asked)
  })

  it('does not reload the book for a conversion that was over before the page opened', async () => {
    api.mockResolvedValue(answer({ job: makeJob({ status: 'completed' }) }))
    const { onFilesChanged } = setup()
    await flush()
    expect(onFilesChanged).not.toHaveBeenCalled()
  })

  it('asks nothing without permission', async () => {
    api.mockClear()
    const enabled = ref(false)
    scope = effectScope()
    scope.run(() => useAudiobookConversion({ bookId: ref(5), enabled, onFilesChanged: vi.fn<() => void>() }))
    await flush()
    expect(api).not.toHaveBeenCalled()
  })

  it('drops an answer about a book the page has left', async () => {
    let resolve!: (value: Response) => void
    api.mockReturnValueOnce(new Promise((done) => (resolve = done)))
    const { job, bookId } = setup()
    bookId.value = 6
    await nextTick()
    resolve(answer({ job: makeJob({ status: 'processing' }) }))
    await flush()
    expect(job.value).toBeNull()
    expect(api).toHaveBeenLastCalledWith('/api/v1/books/6/audiobook-conversion')
  })

  it('starts with exactly the fields the server accepts', async () => {
    const { start, job } = setup()
    await flush()
    api.mockResolvedValue(answer(makeJob({ status: 'queued' }), 202))
    expect(await start(REQUEST)).toBe(true)
    const [url, init] = api.mock.calls.at(-1)!
    expect([url, init!.method, JSON.parse(init!.body as string)]).toEqual(['/api/v1/books/5/audiobook-conversion', 'POST', REQUEST])
    expect(job.value?.status).toBe('queued')
  })

  it('explains a refusal with the server’s reason, or with what failed', async () => {
    const { start, restore, errorKey, job } = setup()
    await flush()
    api.mockResolvedValue(answer({ errorCode: 'read_only_library' }, 409))
    expect(await start(REQUEST)).toBe(false)
    expect(errorKey.value).toBe('book.detail.files.conversion.reasons.read_only_library')
    api.mockResolvedValue(answer({ message: 'nope' }, 500))
    await start(REQUEST)
    expect(errorKey.value).toBe('book.detail.files.conversion.errors.start')
    job.value = makeJob({ status: 'completed' })
    api.mockResolvedValue(answer({ errorCode: 'LIBRARY_BUSY' }, 409))
    expect(await restore()).toBe(false)
    expect(errorKey.value).toBe('book.detail.files.conversion.errors.libraryBusy')
  })

  it('reloads the book after an undo, and not after the originals are deleted', async () => {
    api.mockResolvedValue(answer({ job: makeJob({ status: 'completed' }) }))
    const { restore, deleteOriginals, onFilesChanged } = setup()
    await flush()
    api.mockResolvedValue(answer(makeJob({ status: 'completed', archivedBytes: null, canRestore: false })))
    expect(await deleteOriginals()).toBe(true)
    expect(api).toHaveBeenLastCalledWith('/api/v1/books/5/audiobook-conversion/job-1/originals', { method: 'DELETE' })
    expect(onFilesChanged).not.toHaveBeenCalled()
    expect(await restore()).toBe(true)
    expect(api).toHaveBeenLastCalledWith('/api/v1/books/5/audiobook-conversion/job-1/restore', { method: 'POST' })
    expect(onFilesChanged).toHaveBeenCalledTimes(1)
  })

  it('loads a preview, and says when it could not', async () => {
    const { loadPreview, preview, previewFailed } = setup()
    await flush()
    api.mockResolvedValue(answer(makePreview()))
    await loadPreview()
    expect(preview.value?.outputName).toBe('Dune.m4b')
    api.mockResolvedValue(answer({}, 500))
    await loadPreview()
    expect([preview.value, previewFailed.value]).toEqual([null, true])
  })
})

describe('conversion copy', () => {
  it('has English for every reason and phase the server can send', () => {
    const keys = [
      ...AUDIOBOOK_CONVERSION_ERROR_CODES.map((code) => `reasons.${code}`),
      ...['queued', 'processing', ...AUDIOBOOK_CONVERSION_PHASES].map((phase) => `phases.${phase}`),
    ].map((key) => `book.detail.files.conversion.${key}`)
    expect(keys.filter((key) => !i18n.global.te(key, 'en'))).toEqual([])
  })
})
