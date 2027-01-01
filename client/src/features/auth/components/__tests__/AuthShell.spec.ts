import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { PRODUCT_IDENTITY } from '@bookorbit/types'
import PublicLegalNotices from '@/components/legal/PublicLegalNotices.vue'
import AuthShell from '../AuthShell.vue'

vi.mock('../AuthAppearanceToolbar.vue', () => ({ default: { name: 'AuthAppearanceToolbar', template: '<div />' } }))

function mountShell(wide = false) {
  return mount(AuthShell, { props: { heading: 'Sign in to your account', description: 'Welcome', wide }, slots: { default: '<form />' } })
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('AuthShell', () => {
  it('names the form after its heading and reads the logo as the app name', () => {
    const wrapper = mountShell()
    const section = wrapper.get('section')

    expect(wrapper.get(`#${section.attributes('aria-labelledby')}`).text()).toBe('Sign in to your account')
    expect(section.get('.sr-only').text()).toBe(PRODUCT_IDENTITY.name)
    expect(section.find('form').exists()).toBe(true)
    expect(wrapper.findComponent(PublicLegalNotices).exists()).toBe(true)
  })

  it('switches max width when wide is enabled', () => {
    expect(mountShell().get('section').classes()).toContain('max-w-[22.5rem]')
    expect(mountShell(true).get('section').classes()).toContain('max-w-[26rem]')
  })
})
