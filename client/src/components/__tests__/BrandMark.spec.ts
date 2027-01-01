import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { PRODUCT_IDENTITY } from '@bookorbit/types'
import { BRAND_MARK } from '@/lib/brand-mark'
import BrandMark from '../BrandMark.vue'
import BrandWordmark from '../BrandWordmark.vue'

describe('BrandMark', () => {
  it('draws both pages and the spine at the asked size, hidden from assistive technology', () => {
    const svg = mount(BrandMark, { props: { size: 28 } }).get('svg')

    expect(svg.attributes()).toMatchObject({ width: '28', height: '28', viewBox: BRAND_MARK.viewBox, 'aria-hidden': 'true' })
    expect(svg.findAll('path').map((path) => path.attributes('d'))).toEqual([...BRAND_MARK.pages, BRAND_MARK.spine])
  })

  it.each(['favicon.svg', 'pwa-icon-source.svg'])('matches the artwork in %s', (file) => {
    const source = readFileSync(resolve(process.cwd(), 'public', file), 'utf8')
    const paths = [...source.matchAll(/<path[^>]* d="([^"]+)"/g)].map(([, d]) => d)

    expect(paths).toEqual([...BRAND_MARK.pages, BRAND_MARK.spine])
  })
})

describe('BrandWordmark', () => {
  it('renders the brand mark alongside the product name, hidden from assistive technology', () => {
    const wrapper = mount(BrandWordmark, { props: { height: 20 } })
    const mark = wrapper.getComponent(BrandMark)

    expect(wrapper.attributes('aria-hidden')).toBe('true')
    expect(wrapper.text()).toBe(PRODUCT_IDENTITY.name)
    expect(mark.props('size')).toBe(Math.round(20 * 1.18))
  })
})
