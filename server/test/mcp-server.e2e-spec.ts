import { createHash, randomBytes, randomUUID } from 'crypto';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { hash } from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { Permission, type ApiKeySummary, type CreatedApiKey, type McpAuthorizationPreview } from '@bookorbit/types';

import * as schema from '../src/db/schema';
import { McpClientMetadataService } from '../src/modules/mcp/oauth/mcp-client-metadata.service';
import { closeE2EContext, createE2EContext, type E2EContext } from './e2e/app-harness';

const PASSWORD = 'McpUser12345';
const YEAR = new Date().getUTCFullYear();
const CLIENT_ID = 'https://assistant.example/oauth/client.json';
const REDIRECT_URI = 'https://assistant.example/callback';

interface TestUser {
  id: number;
  token: string;
}

interface BookOptions {
  libraryId: number;
  title: string;
  formats: string[];
  durationSeconds?: number;
  editionName?: string;
}

interface SeededBook {
  id: number;
  fileIds: number[];
}

type ToolAnswer = { isError?: boolean; text: string; data: any };

let addressCounter = 0;
const nextAddress = () => `10.78.0.${(addressCounter += 1)}`;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe('MCP server (e2e)', () => {
  let ctx: E2EContext;
  let origin: string;
  let mainLibrary: number;
  let otherLibrary: number;
  let reader: TestUser;
  let stranger: TestUser;
  let recording: SeededBook;
  let hidden: SeededBook;
  let rated: SeededBook;
  let unrated: SeededBook;

  async function createUser(libraries: number[], permissions: Permission[] = [Permission.ApiKeys]): Promise<TestUser> {
    const username = `mcp-user-${randomUUID().slice(0, 12)}`;
    const [user] = await ctx.db
      .insert(schema.users)
      .values({
        username,
        name: username,
        email: `${username}@example.com`,
        passwordHash: await hash(PASSWORD, 4),
        isDefaultPassword: false,
        provisioningMethod: 'local',
      })
      .returning({ id: schema.users.id });
    if (permissions.length) {
      await ctx.db.insert(schema.userPermissions).values(permissions.map((permissionName) => ({ userId: user.id, permissionName })));
    }
    await ctx.db
      .insert(schema.userLibraryAccess)
      .values(libraries.map((libraryId) => ({ userId: user.id, libraryId, accessLevel: 'viewer' as const })));
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username, password: PASSWORD },
      remoteAddress: nextAddress(),
    });
    return { id: user.id, token: (login.json() as { accessToken: string }).accessToken };
  }

  async function createLibrary(): Promise<number> {
    const [library] = await ctx.db
      .insert(schema.libraries)
      .values({ name: `mcp-library-${randomUUID().slice(0, 8)}` })
      .returning({ id: schema.libraries.id });
    await ctx.db.insert(schema.libraryFolders).values({ libraryId: library.id, path: `/secret-path/${library.id}` });
    return library.id;
  }

  async function createBook(options: BookOptions): Promise<SeededBook> {
    const [folder] = await ctx.db.select().from(schema.libraryFolders).where(eq(schema.libraryFolders.libraryId, options.libraryId));
    const folderPath = `/secret-path/${options.libraryId}/${randomUUID()}`;
    const [book] = await ctx.db
      .insert(schema.books)
      .values({ libraryId: options.libraryId, libraryFolderId: folder.id, folderPath })
      .returning({ id: schema.books.id });
    const fileIds: number[] = [];
    for (const format of options.formats) {
      const [file] = await ctx.db
        .insert(schema.bookFiles)
        .values({
          bookId: book.id,
          libraryFolderId: folder.id,
          absolutePath: `${folderPath}/book.${format}`,
          ino: BigInt(`0x${randomBytes(6).toString('hex')}`),
          format,
          role: 'content',
          durationSeconds: format === 'epub' ? null : (options.durationSeconds ?? 3600),
          mediaOverlayCheckedAt: new Date(),
        } as never)
        .returning({ id: schema.bookFiles.id });
      fileIds.push(file.id);
    }
    await ctx.db.update(schema.books).set({ primaryFileId: fileIds[0] }).where(eq(schema.books.id, book.id));
    await ctx.db.insert(schema.bookMetadata).values({ bookId: book.id, title: options.title, editionName: options.editionName });
    const [author] = await ctx.db
      .insert(schema.authors)
      .values({ name: `Author ${randomUUID()}` })
      .returning({ id: schema.authors.id });
    await ctx.db.insert(schema.bookAuthors).values({ bookId: book.id, authorId: author.id });
    return { id: book.id, fileIds };
  }

  async function finishBook(user: TestUser, bookId: number, endedOn: string, rating: number | null = null): Promise<void> {
    await ctx.db
      .insert(schema.readingAttempts)
      .values({ userId: user.id, bookId, origin: 'manual', startedOn: endedOn, endedOn, outcome: 'completed', rating });
  }

  async function createKey(owner: TestUser, payload: Record<string, unknown> = {}): Promise<CreatedApiKey> {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      headers: bearer(owner.token),
      payload: { name: 'Assistant', audience: 'mcp', ...payload },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json() as CreatedApiKey;
  }

  async function connect(token: string): Promise<Client> {
    const client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/api/v1/mcp`), { requestInit: { headers: bearer(token) } }));
    return client;
  }

  async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolAnswer> {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]?.text ?? '';
    return { isError: result.isError === true, text, data: result.isError ? null : JSON.parse(text) };
  }

  function rawCall(headers: Record<string, string>) {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mcp',
      headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...headers },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      remoteAddress: nextAddress(),
    });
  }

  async function setMcp(enabled: boolean): Promise<void> {
    const response = await ctx.app.inject({ method: 'PUT', url: '/api/v1/mcp/settings', headers: bearer(ctx.adminToken), payload: { enabled } });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ enabled });
  }

  beforeAll(async () => {
    ctx = await createE2EContext();
    await ctx.app.listen(0, '127.0.0.1');
    origin = await ctx.app.getUrl();
    mainLibrary = await createLibrary();
    otherLibrary = await createLibrary();
    reader = await createUser([mainLibrary, otherLibrary]);
    stranger = await createUser([otherLibrary]);

    recording = await createBook({
      libraryId: mainLibrary,
      title: 'The Long Listen',
      formats: ['m4b', 'epub'],
      durationSeconds: 7200,
      editionName: 'Full Cast',
    });
    await createBook({ libraryId: mainLibrary, title: 'The Long Listen', formats: ['m4b'], durationSeconds: 6000, editionName: 'Single Narrator' });
    hidden = await createBook({ libraryId: mainLibrary, title: 'Only For The Reader', formats: ['epub'] });
    rated = await createBook({ libraryId: mainLibrary, title: 'Loved It', formats: ['epub'] });
    unrated = await createBook({ libraryId: otherLibrary, title: 'No Opinion', formats: ['epub'] });
    const disliked = await createBook({ libraryId: otherLibrary, title: 'Not For Me', formats: ['epub'] });

    await ctx.db.insert(schema.userBookStatus).values({ userId: reader.id, bookId: recording.id, status: 'reading' });
    await ctx.db.insert(schema.audiobookProgress).values({
      userId: reader.id,
      bookId: recording.id,
      currentFileId: recording.fileIds[0],
      positionSeconds: 1800,
      percentage: 25,
      capturedAt: new Date(`${YEAR}-01-02T10:00:00Z`),
    });
    await ctx.db.insert(schema.readingSessions).values({
      userId: reader.id,
      bookId: recording.id,
      bookFileId: recording.fileIds[0],
      sessionId: randomUUID(),
      sessionType: 'listen',
      source: 'ios',
      startedAt: new Date(`${YEAR}-01-02T09:00:00Z`),
      endedAt: new Date(`${YEAR}-01-02T09:30:00Z`),
      durationSeconds: 1800,
    } as never);
    await finishBook(reader, rated.id, `${YEAR}-01-05`, 5);
    await finishBook(reader, rated.id, `${YEAR - 1}-03-05`, 4);
    await finishBook(reader, unrated.id, `${YEAR}-01-06`);
    await finishBook(reader, disliked.id, `${YEAR}-01-07`, 2);
    await ctx.db.insert(schema.userBookRatings).values({ userId: reader.id, bookId: rated.id, rating: 5 });
    await ctx.db.insert(schema.userBookNotes).values({ userId: reader.id, bookId: rated.id, note: 'A private opinion' });
    await ctx.db
      .insert(schema.bookmarks)
      .values({ userId: reader.id, bookId: rated.id, title: 'Best scene', note: 'reread this', cfi: 'epubcfi(/6/4!/4/2)' });
  });

  afterAll(async () => {
    await setMcp(false);
    await closeE2EContext(ctx);
  });

  describe('the switch', () => {
    it('is off until an administrator turns it on, and hides everything while off', async () => {
      const settings = await ctx.app.inject({ method: 'GET', url: '/api/v1/mcp/settings', headers: bearer(reader.token) });
      expect(settings.json()).toMatchObject({ enabled: false, url: expect.stringMatching(/\/api\/v1\/mcp$/) });
      expect((await rawCall({})).statusCode).toBe(403);
      expect((await ctx.app.inject({ method: 'GET', url: '/.well-known/oauth-authorization-server' })).statusCode).toBe(404);
      const refused = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/api-keys',
        headers: bearer(reader.token),
        payload: { name: 'Too early', audience: 'mcp' },
      });
      expect(refused.json()).toMatchObject({ statusCode: 403, errorCode: 'MCP_DISABLED' });

      const notAdmin = await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/mcp/settings',
        headers: bearer(reader.token),
        payload: { enabled: true },
      });
      expect(notAdmin.statusCode).toBe(403);
      await setMcp(true);
    });
  });

  describe('who may call', () => {
    it('points a caller with no credential at the sign-in details', async () => {
      const response = await rawCall({});
      expect(response.statusCode).toBe(401);
      const metadataUrl = /resource_metadata="([^"]+)"/.exec(String(response.headers['www-authenticate']))![1];
      const metadata = await ctx.app.inject({ method: 'GET', url: new URL(metadataUrl).pathname });
      expect(metadata.json()).toMatchObject({ resource: expect.stringMatching(/\/api\/v1\/mcp$/) });
    });

    it('refuses sessions and ordinary keys, and an MCP key opens nothing else', async () => {
      const ordinary = await createKey(reader, { audience: 'api' });
      const { token } = await createKey(reader);
      expect((await rawCall(bearer(reader.token))).statusCode).toBe(401);
      expect((await rawCall(bearer(ordinary.token))).statusCode).toBe(401);
      expect((await rawCall({ 'x-api-key': token })).statusCode).toBe(200);
      expect((await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(token) })).statusCode).toBe(401);
      expect((await rawCall({ ...bearer(token), origin: 'https://evil.example' })).statusCode).toBe(403);
    });

    it('never makes an MCP key that can write or administer', async () => {
      for (const extra of [{ access: 'write' }, { permissions: [Permission.LibraryDownload] }, { audience: 'api', sharePersonal: true }]) {
        const response = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/api-keys',
          headers: bearer(reader.token),
          payload: { name: 'Too much', audience: 'mcp', ...extra },
        });
        expect(response.json()).toMatchObject({ errorCode: 'API_KEY_AUDIENCE_MISMATCH' });
      }
    });

    it('stops at once when the key is revoked, or the switch is turned off', async () => {
      const { key, token } = await createKey(reader);
      const client = await connect(token);
      expect((await call(client, 'search_books')).isError).toBe(false);
      await setMcp(false);
      await expect(call(client, 'search_books')).rejects.toThrow();
      await setMcp(true);
      expect((await call(client, 'search_books')).isError).toBe(false);

      await ctx.app.inject({ method: 'DELETE', url: `/api/v1/api-keys/${key.id}`, headers: bearer(reader.token) });
      await expect(call(client, 'search_books')).rejects.toThrow();
    });
  });

  describe('what an assistant can answer', () => {
    it('answers "What am I listening to, where did I stop, and do I have the matching EPUB?"', async () => {
      const client = await connect((await createKey(reader)).token);
      const { data } = await call(client, 'list_current_books');
      expect(data.total).toBe(1);
      expect(data.books[0]).toMatchObject({
        bookId: recording.id,
        title: 'The Long Listen',
        edition: 'Full Cast',
        positions: {
          reading: [],
          listening: { positionSeconds: 1800, percent: 25, durationSeconds: 7200, updatedAt: `${YEAR}-01-02T10:00:00.000Z` },
        },
      });
      expect(data.books[0].formats.sort()).toEqual(['epub', 'm4b']);
    });

    it('answers "Which books did I finish this year and rate at least four stars?"', async () => {
      const client = await connect((await createKey(reader, { sharePersonal: true })).token);
      const period = { from: `${YEAR}-01-01`, to: `${YEAR}-12-31` };
      const top = await call(client, 'list_finished_books', { ...period, minRating: 4 });
      expect(top.data.reads).toEqual([expect.objectContaining({ bookId: rated.id, rating: 5, reread: true, readNumber: 2 })]);
      expect(top.data.total).toBe(1);

      const all = await call(client, 'list_finished_books', period);
      expect(all.data.total).toBe(3);
      expect(all.data.reads.find((read: { bookId: number }) => read.bookId === unrated.id)).toMatchObject({ rating: null, trackedSeconds: null });

      const paged = await call(client, 'list_finished_books', { ...period, pageSize: 2, page: 2 });
      expect(paged.data).toMatchObject({ page: 2, total: 3, hasMore: false });
      expect(paged.data.reads).toHaveLength(1);
    });

    it('tells recordings of one title apart and never sends a path', async () => {
      const client = await connect((await createKey(reader, { sharePersonal: true })).token);
      const found = await call(client, 'search_books', { title: 'long listen', format: 'm4b' });
      expect(found.data.books.map((book: { edition: string }) => book.edition).sort()).toEqual(['Full Cast', 'Single Narrator']);
      const detail = await call(client, 'get_book', { bookId: recording.id });
      expect(detail.data).toMatchObject({ readStatus: { status: 'reading' }, readingAndListeningSync: { state: 'unavailable' } });
      expect(found.text + detail.text).not.toContain('secret-path');
    });

    it('lists sessions by day', async () => {
      const client = await connect((await createKey(reader)).token);
      const { data } = await call(client, 'list_reading_sessions', { from: `${YEAR}-01-01`, to: `${YEAR}-01-03` });
      expect(data.days).toEqual([
        expect.objectContaining({
          day: `${YEAR}-01-02`,
          sessions: [expect.objectContaining({ bookId: recording.id, medium: 'listening', sources: ['ios'] })],
        }),
      ]);
    });

    it('shares ratings, reviews and bookmarks only when asked to', async () => {
      const closed = await connect((await createKey(reader)).token);
      expect((await closed.listTools()).tools.map(({ name }) => name)).not.toContain('get_personal_notes');
      const reads = await call(closed, 'list_finished_books');
      const detail = await call(closed, 'get_book', { bookId: rated.id });
      expect(reads.data.reads[0]).not.toHaveProperty('rating');
      expect(reads.text + detail.text).not.toContain('A private opinion');
      expect(detail.data).not.toHaveProperty('rating');

      const open = await connect((await createKey(reader, { sharePersonal: true })).token);
      const { tools } = await open.listTools();
      expect(tools).toHaveLength(6);
      expect(tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(true);
      expect((await call(open, 'get_personal_notes', { bookId: rated.id })).data).toMatchObject({
        rating: 5,
        review: 'A private opinion',
        bookmarks: { total: 1, items: [{ title: 'Best scene', note: 'reread this' }] },
      });
      expect((await call(open, 'get_personal_notes', { bookId: unrated.id })).data).toMatchObject({
        rating: null,
        review: null,
        bookmarks: { total: 0 },
      });
    });

    it('refuses arguments outside the schema', async () => {
      const client = await connect((await createKey(reader)).token);
      for (const args of [{ pageSize: 500 }, { page: 0 }, { status: 'burned' }]) {
        const outcome = await call(client, 'search_books', args).catch(() => ({ isError: true }));
        expect(outcome.isError).toBe(true);
      }
    });
  });

  describe('two users and limited keys', () => {
    async function expectOnlyOtherLibrary(client: Client) {
      const all = await call(client, 'search_books', { pageSize: 50 });
      expect(all.data.total).toBe(2);
      expect((await call(client, 'search_books', { query: 'Only For The Reader' })).data).toMatchObject({ total: 0, books: [] });
      for (const bookId of [hidden.id, recording.id, 2_000_000_000]) {
        const looked = await call(client, 'get_book', { bookId });
        expect(looked).toMatchObject({ isError: true, text: `Book ${bookId} not found` });
        expect((await call(client, 'get_personal_notes', { bookId })).text).toBe(`Book ${bookId} not found`);
        expect((await call(client, 'list_finished_books', { bookId })).data.total).toBe(0);
        expect((await call(client, 'list_reading_sessions', { bookId })).data.days).toEqual([]);
      }
      expect((await call(client, 'list_current_books')).data.total).toBe(0);
    }

    it("gives another user nothing from a library they cannot see, nor anyone else's history", async () => {
      const client = await connect((await createKey(stranger, { sharePersonal: true })).token);
      await expectOnlyOtherLibrary(client);
      expect((await call(client, 'list_finished_books')).data.total).toBe(0);
    });

    it("keeps a library-limited key inside its libraries, in its owner's own history too", async () => {
      const client = await connect((await createKey(reader, { sharePersonal: true, libraryIds: [otherLibrary] })).token);
      await expectOnlyOtherLibrary(client);
      const finished = await call(client, 'list_finished_books');
      expect(finished.data.total).toBe(2);
      expect(finished.text).not.toContain('Loved It');
      expect(
        (await call(client, 'list_reading_sessions', { days: 14 })).data.days.every((day: { totalSeconds: number }) => day.totalSeconds === 0),
      ).toBe(true);
    });
  });

  describe('connecting an app', () => {
    const verifier = randomBytes(32).toString('base64url');
    const request = {
      clientId: CLIENT_ID,
      redirectUri: REDIRECT_URI,
      responseType: 'code',
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      codeChallengeMethod: 'S256',
      state: 'keep-me',
    };

    beforeAll(() => {
      vi.spyOn(ctx.app.get(McpClientMetadataService) as unknown as { fetchDocument: () => Promise<unknown> }, 'fetchDocument').mockResolvedValue({
        client_id: CLIENT_ID,
        client_name: 'Assistant App',
        redirect_uris: [REDIRECT_URI, 'http://localhost/callback'],
      });
    });

    const authorize = (step: 'preview' | 'approve', payload: Record<string, unknown>, token = reader.token) =>
      ctx.app.inject({ method: 'POST', url: `/api/v1/mcp/authorization/${step}`, headers: bearer(token), payload });

    const tokenRequest = (body: Record<string, string>) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mcp/oauth/token',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams(body).toString(),
      });

    const exchange = (code: string, overrides: Record<string, string> = {}) =>
      tokenRequest({
        grant_type: 'authorization_code',
        code,
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
        ...overrides,
      });

    async function approvedCode(extra: Record<string, unknown> = {}): Promise<string> {
      const response = await authorize('approve', { ...request, ...extra });
      expect(response.statusCode, response.body).toBe(200);
      const redirect = new URL((response.json() as { redirectTo: string }).redirectTo);
      expect(redirect.origin + redirect.pathname).toBe(REDIRECT_URI);
      expect(redirect.searchParams.get('state')).toBe('keep-me');
      expect(redirect.searchParams.get('iss')).toBeTruthy();
      return redirect.searchParams.get('code')!;
    }

    it('shows who is asking, and refuses an address the app does not own', async () => {
      const preview = (await authorize('preview', request)).json() as McpAuthorizationPreview;
      expect(preview).toMatchObject({
        clientName: 'Assistant App',
        clientHost: 'assistant.example',
        redirectHost: 'assistant.example',
        redirectIsLocal: false,
      });
      expect(preview.refuseTo).toContain('error=access_denied');
      expect((await authorize('preview', { ...request, redirectUri: 'http://localhost:4123/callback' })).json()).toMatchObject({
        redirectIsLocal: true,
      });
      expect((await authorize('preview', { ...request, redirectUri: 'https://evil.example/callback' })).json()).toMatchObject({
        errorCode: 'MCP_CLIENT_INVALID',
      });
      expect((await authorize('approve', { ...request, codeChallengeMethod: 'plain' })).json()).toMatchObject({ errorCode: 'MCP_REQUEST_INVALID' });
      const without = await createUser([mainLibrary], []);
      expect((await authorize('approve', request, without.token)).statusCode).toBe(403);
    });

    it('connects, reads, refreshes, and ends when revoked from the key list', async () => {
      const issued = await exchange(await approvedCode({ sharePersonal: true, libraryIds: [otherLibrary] }));
      expect(issued.statusCode, issued.body).toBe(200);
      const tokens = issued.json() as { access_token: string; refresh_token: string };
      const client = await connect(tokens.access_token);
      expect((await call(client, 'search_books')).data.total).toBe(2);
      expect((await ctx.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: bearer(tokens.access_token) })).statusCode).toBe(401);

      const list = (await ctx.app.inject({ method: 'GET', url: '/api/v1/api-keys', headers: bearer(reader.token) })).json() as ApiKeySummary[];
      const connection = list.find((key) => key.connectedApp !== null)!;
      expect(connection).toMatchObject({ name: 'Assistant App', connectedApp: 'assistant.example', hint: '', sharePersonal: true, audience: 'mcp' });
      const regenerate = await ctx.app.inject({ method: 'POST', url: `/api/v1/api-keys/${connection.id}/regenerate`, headers: bearer(reader.token) });
      expect(regenerate.json()).toMatchObject({ errorCode: 'API_KEY_CONNECTED_APP' });

      const refreshed = await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CLIENT_ID });
      const next = refreshed.json() as { access_token: string; refresh_token: string };
      expect((await rawCall(bearer(next.access_token))).statusCode).toBe(200);

      await ctx.app.inject({ method: 'DELETE', url: `/api/v1/api-keys/${connection.id}`, headers: bearer(reader.token) });
      expect((await rawCall(bearer(next.access_token))).statusCode).toBe(401);
      const late = await tokenRequest({ grant_type: 'refresh_token', refresh_token: next.refresh_token, client_id: CLIENT_ID });
      expect(late.statusCode).toBe(400);
      expect(late.json()).toMatchObject({ error: 'invalid_grant' });
    });

    it('accepts a code once, from the app it was made for, with the right verifier', async () => {
      expect((await exchange(await approvedCode(), { code_verifier: 'x'.repeat(43) })).json()).toMatchObject({ error: 'invalid_grant' });
      expect((await exchange(await approvedCode(), { client_id: 'https://other.example/app' })).json()).toMatchObject({ error: 'invalid_grant' });

      const code = await approvedCode();
      const { access_token: token } = (await exchange(code)).json() as { access_token: string };
      expect((await rawCall(bearer(token))).statusCode).toBe(200);
      expect((await exchange(code)).json()).toMatchObject({ error: 'invalid_grant' });
      expect((await rawCall(bearer(token))).statusCode).toBe(401);
    });

    it('ends the connection when an old refresh token comes back', async () => {
      const tokens = (await exchange(await approvedCode())).json() as { access_token: string; refresh_token: string };
      const refresh = () => tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CLIENT_ID });
      expect((await refresh()).statusCode).toBe(200);
      expect((await refresh()).statusCode).toBe(200);
      await ctx.db
        .update(schema.mcpOauthTokens)
        .set({ usedAt: new Date(Date.now() - 5 * 60_000) })
        .where(eq(schema.mcpOauthTokens.tokenHash, createHash('sha256').update(tokens.refresh_token).digest('hex')));
      expect((await refresh()).json()).toMatchObject({ error: 'invalid_grant' });
      expect((await rawCall(bearer(tokens.access_token))).statusCode).toBe(401);
    });

    it('answers OAuth errors in the shape apps read, and lets an app disconnect itself', async () => {
      expect((await tokenRequest({ grant_type: 'password' })).json()).toMatchObject({ error: 'unsupported_grant_type' });
      expect((await tokenRequest({ grant_type: 'authorization_code' })).json()).toMatchObject({ error: 'invalid_request' });
      const { access_token: token } = (await exchange(await approvedCode())).json() as { access_token: string };
      const revoked = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mcp/oauth/revoke',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: `token=${token}`,
      });
      expect(revoked.statusCode).toBe(200);
      expect((await rawCall(bearer(token))).statusCode).toBe(401);
    });
  });
});
