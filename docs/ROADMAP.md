# The Unabridged Roadmap

This roadmap tracks how **The Unabridged** evolves on top of the BookOrbit-compatible core.

## Vision & Guiding Principles

- **Own identity, shared core:** Build a clean, calm library and reading platform under The Unabridged brand while keeping the server wire-compatible with the official BookOrbit mobile apps.
- **First-class mobile and first-class desktop:** Phone and desktop layouts are equal citizens. Neither viewport is treated as a stripped-down fallback or an afterthought.
- **Restrained, uncluttered design:** Favor a bespoke editorial visual identity over generic AI design tropes (no neon gradients, sparkles, or glassmorphism noise). Remove unnecessary caveats, subheadings, promotional nags, and pointless update reminders; show only useful information.
- **Feature stability first:** Do not cut, hide, or alter existing features while establishing the brand, shell, and core UX. Revisit feature changes once the foundation is settled.
- **Built for large libraries:** Preserve user-scoped queries, pagination, targeted field selection, virtualization, and bounded memory for libraries holding tens of thousands of books.

## Immutable Guardrails

### Official BookOrbit Mobile App Compatibility

Keep the core server contract intact so the official BookOrbit iOS, iPadOS, Apple Watch, and Android apps (plus Kobo, KOReader, and OPDS clients) continue working unchanged:

- `GET /api/v1/server-identity` returns `{ "product": "bookorbit", "protocolVersion": 1, "instanceId": "<uuid>" }` with `Cache-Control: no-store`.
- `GET /api/v1/app-info` preserves all fields and feature flags expected by mobile clients (`instanceId`, `version`, `updateAvailable`, `latestVersion`, `maxUploadSizeMb`, `features`, `readAloud`, and optional AI capability sections).
- API routes remain under `/api/v1/*`, database table names stay compatible, and the `@bookorbit/types` workspace alias stays intact.
- `NATIVE_REDIRECT_URI` defaults to `bookorbit://oauth2-callback` for native mobile OAuth sign-in.
- Release checks default to `Jordiejam/The-Unabridged` via `GITHUB_RELEASES_REPO`.

Contract coverage lives in `server/src/modules/server-identity/mobile-contract.test.ts` and `server/test/server-connection-identity.e2e-spec.ts`.

### Legal Compliance (`ADDITIONAL_TERMS.md` & AGPL-3.0)

- Preserve `LICENSE`, `ADDITIONAL_TERMS.md`, copyright notices, and modification dates.
- Keep the non-admin About / Legal Notices dialog accessible on both public auth screens and inside the app, displaying the required BookOrbit attribution, direct links to `https://github.com/bookorbit/bookorbit`, the modified-version notice and date, and complete Corresponding Source links to `https://github.com/Jordiejam/The-Unabridged`.
- Keep all primary names, marks, wordmarks, icons, and titles distinct from BookOrbit trademarks.

## Phases

### Phase 1: Brand & Legal Foundation (Completed)

Merged to `main` (`546b29b`).

- Added `PRODUCT_IDENTITY` in `packages/types/src/brand.ts` as the single source of truth for product name, protocol identifier, source URLs, upstream attribution, and modification notice/date.
- Replaced the spiral galaxy artwork with an open-volume mark and spine cradle across `brand-mark.ts`, `BrandMark.vue`, `BrandWordmark.vue` (with `--brand-font-serif`), `favicon.svg`, `pwa-icon-source.svg`, `logo.svg`, `share-poster.ts`, and regenerated PNG/ICO/badge assets.
- Simplified `AuthShell.vue` to a clean centered layout and removed `AuthGalaxy.vue` and its worker/lib files.
- Set default `GLOW_REACH_DEFAULT = 0` and `DEFAULT_GLOW_TEXTURE = "none"` in `packages/types/src/theme.ts` and `client/public/theme-init.js`, and relabeled the `bookorbit` style option to `Editorial` while keeping all existing styles selectable.
- Updated `LegalNotices.vue` and `PublicLegalNotices.vue` for `ADDITIONAL_TERMS.md` compliance with fork source/license links.
- Removed promotional nags (`SidebarGithubStar.vue` and the upstream Ko-fi button) from `SidebarFooterBar.vue`, explicitly labeled the compatible BookOrbit iOS/Android links, and repointed docs, version, and collation links to `Jordiejam/The-Unabridged`.
- Wired `AppInfoService`, `ReleaseNotesService`, and `whats-new-preview.ts` to `app.githubReleasesRepo` (defaulting to `Jordiejam/The-Unabridged`), updated Swagger and MCP metadata strings to `The Unabridged`, and added `mobile-contract.test.ts`.
- Updated `README.md` with attribution, mobile compatibility contracts, and ownership boundaries.

### Phase 2: First-Class Mobile Shell & Shared Chrome (Next - Issue #4)

- Add persistent bottom navigation on phones (Home, Library, Search, More) coexisting cleanly with the now-playing dock and safe-area insets.
- Group management, admin, and settings under More without crowding primary reader navigation or removing any existing capability.
- Standardize on one title bar, one sheet pattern, and one menu pattern across pages.
- Ensure main controls meet 44x44px touch targets with accessible names and labels on non-obvious icons.
- Keep layouts clean without truncation down to 360px wide (including larger text and longer translations) while maintaining desktop layout quality.

### Phase 3: Core Reading & Browsing Screens

Rework the highest-traffic views with calm hierarchy across both mobile and desktop:

- **Library:** Single header row, one search control, one clearly labeled menu, browsing controls separated from scan/upload/export/edit actions, and a visible route to cover quick actions.
- **Book detail:** Cover, title, progress, and primary Read/Listen button first; secondary actions, metadata editing, and files cleanly grouped behind labeled sheets/controls.
- **Home:** Lead with Continue reading/listening followed by consistent shelves using one predictable scrolling pattern.
- **Settings:** Plain section list with reliable back navigation on phones, removing unnecessary introductory cards before controls.
- **Statistics:** Lead with reading insights rather than storage and metadata health.

### Phase 4: Secondary Views & Full-App Consistency

Bring remaining views onto the shared header, sheet, empty-state, and typography rules:

- Authors, Series, Genres, Collections, and Smart Scopes.
- Reading History, Timeline, Book Requests, Tools, and Jobs.
- Review reader and audio player chrome (ebook, PDF, comic, and audiobook) to decide any targeted cleanup needed for phone and desktop consistency.

### Phase 5: Unabridged Extensions & Feature Evolution (Later)

- Decide which existing features to streamline, consolidate, or make optional.
- Build Unabridged-specific capabilities in cleanly separated Unabridged-owned modules without breaking BookOrbit mobile app wire contracts.

## Architecture & Upstream Sync Strategy

- **Shared core-compatible modules:** Backend API modules under `server/src/modules/`, Drizzle schema under `server/src/db/schema/`, and shared wire contracts in `packages/types/`.
- **Unabridged-owned modules:** `packages/types/src/brand.ts`, mark/wordmark/PWA assets, `AuthShell.vue`, `LegalNotices.vue`, `PublicLegalNotices.vue`, theme defaults, and upcoming navigation/view revamps.
- **Upstream BookOrbit updates:** Cherry-pick or port selected upstream fixes and features deliberately by hand. Do not constrain shell or UI improvements around avoiding merge conflicts with upstream.
