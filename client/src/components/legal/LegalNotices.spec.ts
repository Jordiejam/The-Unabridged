import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { PRODUCT_IDENTITY } from '@bookorbit/types'

import LegalNotices from './LegalNotices.vue'
import PublicLegalNotices from './PublicLegalNotices.vue'
import { useLegalNotices } from './useLegalNotices'

vi.mock('reka-ui', () => ({
  DialogRoot: { props: ['open'], template: '<div v-if="open"><slot /></div>' },
  DialogPortal: { template: '<div><slot /></div>' },
  DialogOverlay: { template: '<div />' },
  DialogContent: { template: '<section class="legal-dialog"><slot /></section>' },
  DialogTitle: { template: '<h2><slot /></h2>' },
  DialogDescription: { template: '<p><slot /></p>' },
}))

describe('LegalNotices', () => {
  beforeEach(() => {
    useLegalNotices().closeLegalNotices()
  })

  it('keeps the legal notice available without authentication or elevated permission', async () => {
    const wrapper = mount(LegalNotices)

    useLegalNotices().openLegalNotices()
    await nextTick()

    const text = wrapper.get('.legal-dialog').text()
    expect(text).toContain('About The Unabridged')
    expect(text).toContain('This is a modified version of BookOrbit and is not an official BookOrbit release.')
    expect(text).toContain(PRODUCT_IDENTITY.modifiedDate)
    expect(text).toContain('Powered by BookOrbit')
    expect(text).toContain('Copyright (C) 2025-2026 neon.')
    expect(text).toContain('Additional copyright is held by the respective BookOrbit contributors.')
    expect(text).toContain('Original project:')
    expect(text).toContain('provided without warranty')
  })

  it('links attribution to upstream and source, license, and additional terms to this repository', async () => {
    const wrapper = mount(LegalNotices)
    useLegalNotices().openLegalNotices()
    await nextTick()

    const links = wrapper.findAll('a')
    expect(links.map((link) => link.attributes('href'))).toEqual([
      'https://github.com/bookorbit/bookorbit',
      'https://github.com/bookorbit/bookorbit',
      'https://github.com/Jordiejam/The-Unabridged',
      'https://github.com/Jordiejam/The-Unabridged/blob/main/LICENSE',
      'https://github.com/Jordiejam/The-Unabridged/blob/main/ADDITIONAL_TERMS.md',
    ])
  })

  it('uses an inline linked attribution on public pages', async () => {
    const wrapper = mount(PublicLegalNotices)

    const attribution = wrapper.get('a')
    expect(attribution.text()).toBe('Powered by BookOrbit')
    expect(attribution.attributes('href')).toBe('https://github.com/bookorbit/bookorbit')
    expect(wrapper.classes()).not.toContain('fixed')

    await wrapper.get('button').trigger('click')
    expect(useLegalNotices().open.value).toBe(true)
  })
})
