import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AudiobookConversionJob, AudiobookConversionPreview } from '@bookorbit/types'
import { activateI18nLocale } from '@/i18n'
import AudiobookConversionPanel from '../components/AudiobookConversionPanel.vue'
import { makeJob, makePreview } from './fixtures'

const api = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>())
vi.mock('@/lib/api', () => ({ api }))

const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: () => Promise.resolve(body) }) as Response
let wrapper: VueWrapper | null = null

async function show(job: AudiobookConversionJob | null, props = {}, preview: AudiobookConversionPreview = makePreview()) {
  api.mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method) return Promise.resolve(answer(makeJob({ status: init.method === 'POST' ? 'queued' : 'cancelled' })))
    return Promise.resolve(answer(url.endsWith('/preview') ? preview : { job }))
  })
  wrapper = mount(AudiobookConversionPanel, {
    attachTo: document.body,
    props: { bookId: 5, trackCount: 3, canConvert: true, canDeleteOriginals: true, ...props },
  })
  await flushPromises()
  return wrapper
}

const inPage = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)
const button = (name: string) => inPage<HTMLButtonElement>(`[data-test="conversion-${name}"]`)
const sent = () => api.mock.calls.filter(([, init]) => init?.method)

beforeAll(() => activateI18nLocale('en'))
beforeEach(() => {
  api.mockReset()
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

describe('AudiobookConversionPanel', () => {
  it('stays out of the way when there is nothing to convert or no permission to', async () => {
    expect((await show(null, { trackCount: 1 })).find('section').exists()).toBe(false)
    wrapper!.unmount()
    expect((await show(null, { canConvert: false })).find('section').exists()).toBe(false)
    wrapper!.unmount()
    expect((await show(makeJob({ archivedBytes: null, canRestore: false }), { trackCount: 1 })).find('section').exists()).toBe(false)
  })

  it('converts with the settings that suit the book', async () => {
    const panel = await show(null)
    expect(panel.text()).toContain('This audiobook is 3 files')
    button('open')!.click()
    await flushPromises()
    expect(document.body.textContent).toContain('Dune.m4b')
    expect(document.body.textContent).toContain('3 chapters, one for each file')
    button('start')!.click()
    await flushPromises()
    expect(JSON.parse(sent()[0]![1]!.body as string)).toEqual({ method: 'encode', bitrateKbps: 128, channels: 1 })
    expect(panel.text()).toContain('Waiting to be converted')
    expect(button('start')).toBeNull()
  })

  it('joins without encoding again by default when the tracks allow it', async () => {
    await show(null, {}, makePreview({ canCopy: true }))
    button('open')!.click()
    await flushPromises()
    expect(button('bitrate')).toBeNull()
    button('start')!.click()
    await flushPromises()
    expect(JSON.parse(sent()[0]![1]!.body as string).method).toBe('copy')
  })

  it('says why a book cannot be converted, and offers no way to start', async () => {
    await show(null, {}, makePreview({ blockers: ['read_only_library'] }))
    button('open')!.click()
    await flushPromises()
    expect(button('blockers')!.textContent).toContain('This library is read-only.')
    expect(button('start')!.disabled).toBe(true)
  })

  it('shows progress, and no cancel once the files are being swapped', async () => {
    const panel = await show(makeJob({ status: 'processing', phase: 'converting', percent: 42 }))
    expect(panel.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('42')
    expect(button('cancel')).not.toBeNull()
    expect(button('open')).toBeNull()
    panel.unmount()
    await show(makeJob({ status: 'processing', phase: 'replacing' }))
    expect(button('cancel')).toBeNull()
  })

  it('gives the reason a conversion failed and lets it be tried again', async () => {
    const panel = await show(makeJob({ status: 'failed', errorCode: 'verification_failed' }))
    expect(panel.text()).toContain('did not pass its check')
    expect(button('open')!.textContent).toContain('Try again')
  })

  it('asks before undoing or deleting the originals', async () => {
    const panel = await show(makeJob(), { trackCount: 1 })
    expect(panel.text()).toContain('The 3 original files (2 kB) are kept')
    button('delete-originals')!.click()
    await flushPromises()
    expect(document.body.textContent).toContain('Delete the original files?')
    expect(sent()).toEqual([])
  })

  it('leaves deleting the originals to those who may delete', async () => {
    await show(makeJob(), { trackCount: 1, canDeleteOriginals: false })
    expect(button('restore')).not.toBeNull()
    expect(button('delete-originals')).toBeNull()
  })

  it('updates disk space blockers when the chosen bitrate changes', async () => {
    // 1000s at 48 kbps = 6 MB; at 192 kbps = 24 MB. Margin is 256 MiB.
    const margin = 256 * 1024 * 1024
    await show(
      null,
      {},
      makePreview({
        totalDurationMs: 1_000_000,
        defaultBitrateKbps: 48,
        workFreeBytes: 2 * 10 * 1024 * 1024 + margin,
        libraryFreeBytes: 1e12,
      }),
    )
    button('open')!.click()
    await flushPromises()
    expect(button('start')!.disabled).toBe(false)
    expect(button('blockers')).toBeNull()

    const select = button('bitrate') as unknown as HTMLSelectElement
    select.value = '192'
    select.dispatchEvent(new Event('change'))
    await flushPromises()
    expect(button('blockers')).not.toBeNull()
    expect(button('start')!.disabled).toBe(true)
  })
})
