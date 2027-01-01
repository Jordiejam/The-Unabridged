# The Unabridged

A self-hosted personal library and reading platform for ebooks, PDFs, audiobooks, and comics.

> **This is a modified version of BookOrbit and is not an official BookOrbit release.**
> Modified: 2027-01-01
>
> Powered by [BookOrbit](https://github.com/bookorbit/bookorbit)

Source code for this modified version: [https://github.com/Jordiejam/The-Unabridged](https://github.com/Jordiejam/The-Unabridged)

## Quick Start

### Local Development

Requirements: Node >= 24, pnpm >= 9, Docker (for PostgreSQL).

```bash
git clone https://github.com/Jordiejam/The-Unabridged.git
cd The-Unabridged
docker compose -f docker-compose.dev.yml up -d
cp server/.env.example server/.env
pnpm install
cd server && pnpm db:migrate && cd ..
pnpm dev
```

### Docker

```bash
mkdir the-unabridged && cd the-unabridged
mkdir -p books data/app data/postgres
curl -fsSLo .env https://raw.githubusercontent.com/Jordiejam/The-Unabridged/main/.env.example
curl -fsSLo docker-compose.yml https://raw.githubusercontent.com/Jordiejam/The-Unabridged/main/docker-compose.yml
```

Set `APP_URL`, `BOOKS_HOST_PATH`, `POSTGRES_PASSWORD`, `JWT_SECRET`, and `SETUP_BOOTSTRAP_TOKEN` in `.env`, then run:

```bash
docker compose up -d
```

See [docs/ROADMAP.md](docs/ROADMAP.md) for the phase plan, [docs/STORAGE.md](docs/STORAGE.md) for storage requirements, and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for development guides.

## BookOrbit Mobile App Compatibility

The Unabridged maintains strict wire-protocol compatibility with the official BookOrbit iOS, iPadOS, Apple Watch, and Android apps, as well as Kobo, KOReader, and OPDS clients.

Immutable compatibility contracts:

- `GET /api/v1/server-identity` returns `{ "product": "bookorbit", "protocolVersion": 1, "instanceId": "<uuid>" }` with `Cache-Control: no-store`.
- `GET /api/v1/app-info` preserves all fields and feature flags expected by mobile clients (`instanceId`, `version`, `updateAvailable`, `latestVersion`, `maxUploadSizeMb`, `features`, `readAloud`, and optional AI capability sections).
- `NATIVE_REDIRECT_URI` defaults to `bookorbit://oauth2-callback` so native mobile OAuth sign-in continues working out of the box.
- Database table names, API paths under `/api/v1/*`, and the `@bookorbit/types` shared workspace alias stay compatible with the core server contract.

Release checks default to `Jordiejam/The-Unabridged` via `GITHUB_RELEASES_REPO` so this server does not prompt about upstream BookOrbit releases.

## Architecture & Ownership Boundaries

- **Shared core-compatible modules:** Backend API modules under `server/src/modules/` (identity, library, sync, readers, audiobooks, Kobo, KOReader, OPDS, MCP, book requests), Drizzle schema under `server/src/db/schema/`, and shared wire contracts in `packages/types/`.
- **Unabridged-owned identity & UI:** `packages/types/src/brand.ts` (`PRODUCT_IDENTITY`), bespoke mark and wordmark (`client/src/lib/brand-mark.ts`, `BrandMark.vue`, `BrandWordmark.vue`, `client/public/favicon.svg`, `client/public/pwa-icon-source.svg`), clean auth shell (`AuthShell.vue`), legal notices (`LegalNotices.vue`, `PublicLegalNotices.vue`), and default theme settings (`packages/types/src/theme.ts`, `client/public/theme-init.js`).

## Attribution & License

> **Powered by BookOrbit**
>
> Copyright (C) 2025-2026 neon.
>
> Additional copyright is held by the respective BookOrbit contributors.
>
> Original project: <https://github.com/bookorbit/bookorbit>
>
> Licensed under the GNU Affero General Public License, version 3 only, with additional terms. This software is provided without warranty. You may redistribute and modify it under those terms.

Full license and additional terms are preserved in this repository:

- [LICENSE](LICENSE) (GNU AGPLv3)
- [ADDITIONAL_TERMS.md](ADDITIONAL_TERMS.md) (BookOrbit Additional Terms to the GNU AGPLv3)
- [Corresponding Source](https://github.com/Jordiejam/The-Unabridged)
