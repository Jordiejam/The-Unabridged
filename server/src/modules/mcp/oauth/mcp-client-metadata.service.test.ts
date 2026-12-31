import { safeFetch } from '../../../common/utils/safe-fetch';
import { matchesRedirect, McpClientMetadataService } from './mcp-client-metadata.service';

vi.mock('../../../common/utils/safe-fetch', () => ({ safeFetch: vi.fn() }));

const CLIENT_ID = 'https://assistant.example/client.json';
const document = { client_id: CLIENT_ID, client_name: 'Assistant', redirect_uris: ['https://assistant.example/callback'] };

function answer(body: unknown, init?: ResponseInit) {
  vi.mocked(safeFetch).mockResolvedValueOnce(new Response(typeof body === 'string' ? body : JSON.stringify(body), init));
}

const refused = { response: { errorCode: 'MCP_CLIENT_INVALID' } };

describe('McpClientMetadataService', () => {
  const service = new McpClientMetadataService();

  beforeEach(() => vi.mocked(safeFetch).mockReset());

  it('reads an app from its document, without following redirects and at the address that was checked', async () => {
    answer(document);
    await expect(service.resolve(CLIENT_ID)).resolves.toEqual({
      clientId: CLIENT_ID,
      name: 'Assistant',
      host: 'assistant.example',
      redirectUris: document.redirect_uris,
    });
    expect(safeFetch).toHaveBeenCalledWith(CLIENT_ID, expect.objectContaining({ redirect: 'error' }), { pinResolvedAddress: true });
  });

  it('cleans a name meant to mislead, and falls back to the host', async () => {
    answer({ ...document, client_name: 'Safe\u202e\n\n  App' });
    expect((await service.resolve(CLIENT_ID)).name).toBe('Safe App');
    answer({ ...document, client_name: '\u200b ' });
    expect((await service.resolve(CLIENT_ID)).name).toBe('assistant.example');
  });

  it.each([
    'http://assistant.example/client.json',
    'https://assistant.example/',
    'https://a:b@assistant.example/c',
    'https://assistant.example/c#x',
    'my-app',
  ])('refuses %s without fetching it', async (clientId) => {
    await expect(service.resolve(clientId)).rejects.toMatchObject(refused);
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it('refuses a document that belongs to another app, is broken, too large or missing', async () => {
    answer({ ...document, client_id: 'https://assistant.example/other.json' });
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject(refused);
    answer('not json');
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject(refused);
    answer(`"${'x'.repeat(70_000)}"`);
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject(refused);
    answer(document, { status: 404 });
    await expect(service.resolve(CLIENT_ID)).rejects.toMatchObject(refused);
  });
});

describe('matchesRedirect', () => {
  it.each([
    ['https://a.example/cb', 'https://a.example/cb', true],
    ['https://a.example/cb', 'https://a.example:8443/cb', false],
    ['https://a.example/cb', 'https://a.example/cb/../evil', false],
    ['http://localhost/callback', 'http://localhost:4123/callback', true],
    ['http://127.0.0.1:1/callback', 'http://127.0.0.1:4123/callback', true],
    ['http://localhost/callback', 'http://localhost:4123/other', false],
    ['http://localhost/callback', 'http://localhost.evil.example/callback', false],
    ['http://localhost/callback', 'http://evil@localhost:1/callback', false],
  ])('registered %s, asked %s: %s', (registered, requested, expected) => {
    expect(matchesRedirect(registered, requested)).toBe(expected);
  });
});
