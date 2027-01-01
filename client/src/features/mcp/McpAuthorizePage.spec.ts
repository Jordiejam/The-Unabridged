import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import type { McpAuthorizationPreview } from '@bookorbit/types'
import McpAuthorizePage from './McpAuthorizePage.vue'

const QUERY = {
  client_id: 'https://assistant.example/client.json',
  redirect_uri: 'https://assistant.example/callback',
  response_type: 'code',
  code_challenge: 'c'.repeat(43),
  code_challenge_method: 'S256',
  state: 'xyz',
}
const PREVIEW: McpAuthorizationPreview = {
  clientName: 'Assistant',
  clientHost: 'assistant.example',
  redirectHost: 'assistant.example',
  redirectIsLocal: false,
  refuseTo: 'https://assistant.example/callback?error=access_denied',
}

const route = reactive<{ query: Record<string, string> }>({ query: {} })
const permitted = ref(true)
const requests: { path: string; body: unknown }[] = []
let preview = PREVIEW

vi.mock('vue-router', () => ({ useRoute: () => route }))
vi.mock('@/features/auth/components/AuthShell.vue', () => ({
  default: { props: ['heading', 'description'], template: '<div><h1>{{ heading }}</h1><p>{{ description }}</p><slot /></div>' },
}))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ username: 'reader' }) }) }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => permitted.value }) }))
vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({ libraries: ref([{ id: 4, name: 'Fiction' }]), fetchLibraries: vi.fn<() => Promise<void>>() }),
}))
vi.mock('@/lib/api', () => ({
  NetworkError: class extends Error {},
  api: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(async (path: string, init?: RequestInit) => {
    requests.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (path.endsWith('/preview')) return Response.json(preview)
    if (path.endsWith('/approve')) return Response.json({ redirectTo: 'https://assistant.example/callback?code=1' })
    return Response.json({ enabled: true, maxLifetimeDays: null })
  }),
}))

const assign = vi.fn<(url: string) => void>()

async function mountPage() {
  const wrapper = mount(McpAuthorizePage)
  await flushPromises()
  return wrapper
}

describe('McpAuthorizePage', () => {
  beforeEach(() => {
    route.query = { ...QUERY }
    permitted.value = true
    preview = PREVIEW
    requests.length = 0
    assign.mockReset()
    vi.stubGlobal('location', { ...window.location, assign })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows who is asking and shares nothing personal unless it is ticked', async () => {
    const wrapper = await mountPage()

    expect(wrapper.text()).toContain('Connect Assistant?')
    expect(wrapper.text()).toContain('Details published by assistant.example')
    expect(wrapper.find('[data-testid="mcp-local-warning"]').exists()).toBe(false)

    await wrapper.find('form').trigger('submit')
    await flushPromises()

    expect(requests.find(({ path }) => path.endsWith('/approve'))?.body).toEqual({
      clientId: QUERY.client_id,
      redirectUri: QUERY.redirect_uri,
      responseType: 'code',
      codeChallenge: QUERY.code_challenge,
      codeChallengeMethod: 'S256',
      state: 'xyz',
      sharePersonal: false,
      libraryIds: null,
      expiresInDays: 90,
    })
    expect(assign).toHaveBeenCalledWith('https://assistant.example/callback?code=1')
  })

  it('sends the chosen libraries and sharing, and never an empty limit', async () => {
    const wrapper = await mountPage()
    await wrapper.find('input[value="some"]').setValue()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(assign).not.toHaveBeenCalled()

    for (const box of wrapper.findAll('input[type="checkbox"]')) await box.setValue(true)
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(requests.find(({ path }) => path.endsWith('/approve'))?.body).toMatchObject({ libraryIds: [4], sharePersonal: true })
  })

  it('goes back to the app without approving when refused', async () => {
    const wrapper = await mountPage()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Do not allow')!
      .trigger('click')

    expect(assign).toHaveBeenCalledWith(PREVIEW.refuseTo)
    expect(requests.some(({ path }) => path.endsWith('/approve'))).toBe(false)
  })

  it('warns when the request comes from a program on this device', async () => {
    preview = { ...PREVIEW, redirectHost: 'localhost:4000', redirectIsLocal: true }
    const wrapper = await mountPage()
    expect(wrapper.find('[data-testid="mcp-local-warning"]').exists()).toBe(true)
  })

  it('asks the server nothing without the permission or a complete request', async () => {
    permitted.value = false
    expect((await mountPage()).text()).toContain('needs the Create API keys permission')

    permitted.value = true
    route.query = { client_id: QUERY.client_id }
    expect((await mountPage()).text()).toContain('Start again from the app')
    expect(requests).toEqual([])
  })
})
