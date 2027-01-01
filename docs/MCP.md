# MCP Server for AI Assistants

BookOrbit can act as an MCP server, so an AI assistant such as Claude can answer questions about a person's library and reading history. For example: "What am I listening to, where did I stop, and do I have the matching EPUB?" or "Which books did I finish this year and rate at least four stars?"

It is part of the main server, off by default, and can only read.

## Turn it on

An administrator with **Manage app settings** turns it on under **Settings > Server > Users & Access > AI assistants (MCP)**. That page also shows the address to give to the assistant:

```text
<APP_URL>/api/v1/mcp
```

`APP_URL` must be the address people use to open BookOrbit. Claude on the web, on phones, and on the desktop connects from Anthropic's servers, so it needs a public `https` address on port 443. Claude Code connects from the machine it runs on, so a local address is enough.

If a reverse proxy only forwards some paths, it must also forward these, which is where apps look for the sign-in details:

- `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/api/v1/mcp`
- `/.well-known/oauth-authorization-server`

A login wall in front of BookOrbit, such as Cloudflare Access, also blocks assistants unless these paths and everything under `/api/v1/mcp` are let through. BookOrbit still checks the credential on every request.

Turning the server off stops every connection at once. Nothing is revoked, so the same connections work again when it is turned back on.

## Connect an assistant

Connecting needs the **Create API keys** permission (`api_keys`), because every connection is listed and revoked like an API key.

### By signing in (OAuth)

In Claude, add a custom connector with the address above. In Claude Code, run this and then sign in with `/mcp`:

```bash
claude mcp add --transport http bookorbit https://books.example.com/api/v1/mcp
```

BookOrbit opens a page that names the app and the site that vouches for it. The person chooses the libraries, whether to share ratings, reviews and bookmarks, and how long the connection lasts.

If the page warns that the request comes from a program on the same device, the name shown cannot be proven. Allow it only right after starting the sign-in yourself.

### With an MCP key

For an app that cannot sign in, create a key under **Settings > You > API keys** and choose **AI assistant (MCP)**:

```bash
claude mcp add --transport http bookorbit https://books.example.com/api/v1/mcp --header "Authorization: Bearer $BOOKORBIT_API_KEY"
```

The choice of key type only appears while the MCP server is on. An MCP key works only at the MCP address, and other API keys do not work there.

## What a connection can see

- Only what its owner can see, narrowed to the libraries chosen for it. Both are checked on every request, so removing a person's library access takes effect on the next question.
- The library, current books, finished books, and reading sessions. Those are always included.
- Ratings, reviews, and bookmarks only when **Share ratings, reviews and bookmarks** is ticked. It is off by default.
- Never book contents, files, file paths, highlights, journal entries, other people's activity, settings, or credentials.

Finished books and sessions leave out libraries the person has hidden from Statistics, the same as the Reading History page.

Everything comes from BookOrbit's own database. Nothing is fetched from StoryGraph, Hardcover, or any other service while answering, so only what BookOrbit has already saved can appear.

What the assistant reads is sent to the company that runs it. Descriptions, reviews, and bookmarks are text written by others or taken from files, so the server tells assistants to treat them as data and not as instructions. That lowers the risk of misleading text but cannot remove it, which is one reason there are no tools that change anything.

## Tools

The list is fixed. Each tool publishes its full input schema through `tools/list`. Dates are `YYYY-MM-DD` in the person's time zone. A `null` means "not recorded" and never zero.

| Tool                    | Inputs, all optional unless marked                                                                                      | Answers                                                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_books`          | `query`, `title`, `author`, `narrator`, `series`, `format`, `status`, `page`, `pageSize`                                | Books with a stable `bookId`. Each edition or recording is its own result unless one book holds several formats.                                                     |
| `get_book`              | `bookId` (required)                                                                                                     | Details, series order, formats, files, duration, status, separate reading and listening positions with times, whether the two are kept in sync, and linked editions. |
| `list_current_books`    | `includeOnHold`, `page`, `pageSize`                                                                                     | Books being read or listened to, with positions.                                                                                                                     |
| `list_finished_books`   | `from`, `to`, `query`, `bookId`, `outcomes`, `oldestFirst`, `page`, `pageSize`, and `minRating` when ratings are shared | One entry for each read, so a reread book appears more than once. Reads with no finish date are left out when `from` or `to` is given.                               |
| `list_reading_sessions` | `from`, `to`, `medium`, `bookId`, `days`                                                                                | Sessions grouped by day.                                                                                                                                             |
| `get_personal_notes`    | `bookId` (required), `page`, `pageSize`                                                                                 | The person's rating, review, and bookmarks. This tool is not offered unless they are shared.                                                                         |

Community ratings name the site they came from and are kept apart from the person's own rating.

## Limits

- 120 requests a minute for each connection. More answers `429`.
- 50 results a page at most, 20 for `list_current_books`, and 14 days of sessions.
- An answer over 200,000 characters is refused with a message asking for a smaller page.
- A person can have 25 active API keys and connections together.

## Revoke a connection

Every key and connected app is listed under **Settings > You > API keys**, with when it was last used. **Revoke** stops it on its next request. Administrators with **Manage users** can do the same from a person's page.

A connection also stops when its owner loses the `api_keys` permission, is suspended, or is deleted, when it expires, or when API keys are turned off for the whole server. A connected app that is not used for 90 days has to sign in again.

## How sign-in works

For people writing an MCP client:

- Authorization code flow with PKCE (`S256` only) and public clients only. The redirect carries `iss`.
- The client ID must be an `https` URL of a [client ID metadata document](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/). There is no dynamic client registration and no way to register a client by hand. An app that supports neither the document nor a custom header cannot connect.
- Redirects go to `https` addresses listed in the document, or to a loopback address, where the port may differ.
- Access tokens last one hour. Refresh tokens last 90 days, are replaced on each use, and never outlive the connection. Using an old refresh token more than a minute after it was replaced revokes the connection.
- `POST /api/v1/mcp/oauth/token` and `POST /api/v1/mcp/oauth/revoke` take form-encoded bodies.
- Only hashes of codes and tokens are stored.

## Logs and audit

Each tool call logs the tool, user, key, time taken, and size of the answer. Inputs and answers are never logged. Connecting an app, creating a key, and revoking either appear in the audit log.

## Updating from upstream

The feature lives in `server/src/modules/mcp`, `client/src/features/mcp`, and one migration, `0198_add_mcp_server`, which adds columns to `api_keys` and two tables. It also extends the API key, reading history, and app settings code. When merging an upstream release:

- Upstream may add its own migration with the same number, or one dated before this one. Drizzle skips a migration dated earlier than the newest one already applied, so give that migration a later date before running it on a database that already has this one.
- Run `test/mcp-server.e2e-spec.ts` in `server`. It connects a real MCP client, and covers two people with different libraries, revocation, and the sign-in flow.
