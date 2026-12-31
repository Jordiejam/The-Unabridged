import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import McpAdminSettings from './McpAdminSettings.vue'

const { api } = vi.hoisted(() => ({ api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>() }))
vi.mock('@/lib/api', () => ({ api, NetworkError: class extends Error {} }))

const OFF = { enabled: false, url: 'http://books.local/api/v1/mcp', secure: false }

async function mountPage() {
  const wrapper = mount(McpAdminSettings)
  await flushPromises()
  return wrapper
}

describe('McpAdminSettings', () => {
  beforeEach(() => {
    api.mockReset()
    api.mockResolvedValueOnce(Response.json(OFF))
  })

  it('shows only the switch while off, then the address and the https warning once on', async () => {
    const wrapper = await mountPage()
    expect(wrapper.find('#mcp-address').exists()).toBe(false)

    api.mockResolvedValueOnce(Response.json({ ...OFF, enabled: true }))
    await wrapper.find('[role="switch"]').trigger('click')
    await flushPromises()

    expect(api.mock.calls[1]).toEqual(['/api/v1/mcp/settings', expect.objectContaining({ method: 'PUT', body: '{"enabled":true}' })])
    expect(wrapper.find<HTMLInputElement>('#mcp-address').element.value).toBe(OFF.url)
    expect(wrapper.find('[data-testid="mcp-not-secure"]').exists()).toBe(true)
    expect(wrapper.text()).toContain(`claude mcp add --transport http bookorbit ${OFF.url}`)
  })

  it('goes back to off when saving fails', async () => {
    const wrapper = await mountPage()
    api.mockResolvedValueOnce(new Response('{}', { status: 500 }))
    await wrapper.find('[role="switch"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[role="switch"]').attributes('aria-checked')).toBe('false')
    expect(wrapper.find('[role="alert"]').text()).toBe('The MCP settings could not be saved.')
  })
})
