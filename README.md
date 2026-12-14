# BNLog

A self-hosted **osu! Beatmap Nominator (BN) queue, request intake, and portfolio board** built with vanilla JavaScript, CSS, and **Cloudflare Workers + D1 + KV**.

> Live instance: [https://ttmnzk.space](https://ttmnzk.space)

---

## Features

- **Dual Visual Themes (Endfield & Classic)**: Switch themes in real time with Light / Dark / Auto modes, accent presets, and global customizable wallpaper, blur, dim, and icon settings.
- **Grid View**:
  - Free-positioned draggable windows with **S / M / L** layout presets, edge/guideline snapping, fold/collapse toggles, and automatic responsive flow mode on narrow viewports.
  - **Vertical drag-to-resize** bottom handle on every window (double-click handle to reset height to preset default).
- **List View & Interactive Statistics**:
  - Search across titles, hosts, 2nd BNs, statuses, and difficulties, paired with column/status/2nd-BN filters and sorting.
  - Floating draggable Statistics overview (counts, genre & language pie charts, host/2nd BN breakdowns, star ratings, and extremes).
- **Inbox Sidebar**:
  - Defaults to newest-added cards at the top (`createdAt` desc → `updatedAt` desc → numeric `id` desc).
  - Compact selector to group Inbox cards cleanly by **Latest**, **By Status**, **By 2nd BN**, or **By Star ★** with collapsible group headers.
- **Zero-Chat Configurable Special Request Forms**:
  - Admins can create, edit, reorder, enable/disable, and delete custom **Special Request Forms** directly in the web UI (**Pending Requests → Manage Forms** or **Global Settings → Data**), each with a custom banner (URL, compressed image upload, or built-in CSS gradient), accent color, rules + optional reference link, optional preset single-select tag pills, optional length guideline, and shareable `/?request=<id>` deep links.
  - Verified osu! OAuth mappers submit **beatmapset links only** (strict zero-chat URL validation + optional preset enum tags).
  - Server-enforced **24-hour cooldown** per mapper account and duplicate prevention.
  - Dedicated **Pending Requests** queue visible only to admins, filtered dynamically by form, with one-click **Accept** (moves to Inbox) or **Reject** (archives to admin-only Trash).
- **Admin Operations & Daily Backups**:
  - Bulk status/column/delete actions, inline 2nd BN & status editors, private admin memos (stripped from all non-admin responses), and undoable soft-delete Trash restore/purge.
  - Scheduled Cloudflare Cron trigger exporting daily D1 snapshots into KV (`14`-day retention, excluding OAuth token cache).
- **osu! API v2 Rate-Limit Compliance**:
  - `1200ms` pacing (`≤ 50 req/min`) across batch metadata sync and nomination scans.
  - Automatic HTTP `429` `Retry-After` & exponential backoff retries, safe pause on exhaustion, `10`-minute freshness skip & `Ranked` skip during batch sync, `60`-second single-card refresh cooldown, D1-cached app token, and cancellable sync progress UI.

---

## Architecture & Directory Layout

```text
.
├── build.ps1                      # Bundles frontend/ -> server/public/ + syntax check
├── frontend/                      # Modular vanilla HTML / CSS / JS source
│   ├── index.html
│   ├── styles.css                 # Endfield theme & base styles
│   ├── styles-classic.css         # Classic theme styles
│   └── js/                        # Ordered modules bundled into app.js (01..05)
├── server/                        # Cloudflare Worker + D1 backend & local Node server
│   ├── src/
│   │   ├── index.js               # Worker router, osu! OAuth, rate limiter, KV backup cron
│   │   ├── handlers.js            # RPC handlers, osu! API client, request intake
│   │   └── http.js                # JSON / error helpers
│   ├── assets/                    # Default backgrounds, banners & favicon
│   ├── migrations/                # D1 schema migrations
│   ├── scripts/
│   │   ├── build_public.mjs       # Asset & JS bundler
│   │   ├── dev-node.mjs           # Local HTTP + node:sqlite server (runs Worker code)
│   │   ├── smoke.mjs              # 90 end-to-end & compliance smoke tests
│   │   ├── verify.mjs             # Build + syntax check + local test runner
│   │   ├── deploy.ps1             # Wrangler deploy + live /api/status verification
│   │   ├── push-d1.ps1            # Apply schema & migrations to remote D1
│   │   └── backup.ps1             # Manual backup trigger helper
│   ├── schema.sql                 # SQLite / D1 database schema
│   ├── seed.sql                   # Sample/initial dataset
│   ├── wrangler.example.toml      # Example Cloudflare Wrangler config (copy to wrangler.toml)
│   ├── .dev.vars.example          # Example local env vars (copy to .dev.vars)
│   └── .secrets.example           # Example deploy secrets (copy to .secrets)
└── tools/                         # Optional Chromium CDP screenshot & visual test utilities
```

---

## Requirements

- **Node.js 24+** (uses built-in `node:sqlite`, `fetch`, and `WebSocket`)
- **Cloudflare account** + `wrangler` (for cloud deployment)
- **osu! OAuth Application** (only needed for osu! login & live beatmap lookups; offline dev/testing works with `LOCAL_MOCK_OSU=1` or `LOCAL_ADMIN=1`)

---

## Local Development & Verification

1. **Run the offline verification suite (build + syntax check + 90 smoke tests):**
   ```bash
   cd server
   npm run verify
   ```
   No Cloudflare credentials or osu! secrets are required.

2. **Start the local server:**
   ```bash
   cd server
   cp .dev.vars.example .dev.vars
   # Optionally edit .dev.vars with your OSU_CLIENT_ID / OSU_CLIENT_SECRET / ADMIN_OSU_IDS
   npm run dev
   ```
   Open [http://127.0.0.1:8787](http://127.0.0.1:8787).

   For instant local admin testing without configuring OAuth:
   ```powershell
   $env:LOCAL_ADMIN="1"; $env:LOCAL_MOCK_OSU="1"; npm run dev
   ```

3. **Build static assets manually:**
   ```powershell
   powershell -File .\build.ps1
   ```
   (Outputs bundled assets to `server/public/`, which is gitignored.)

---

## Cloudflare Workers Deployment

1. **Install dependencies:**
   ```bash
   cd server
   npm ci
   ```

2. **Configure Wrangler & secrets (gitignored files):**
   ```bash
   cp server/wrangler.example.toml server/wrangler.toml
   cp server/.secrets.example server/.secrets
   ```
   - Create a D1 database (`npx wrangler d1 create bnlog`) and a KV namespace (`npx wrangler kv namespace create BACKUPS`), then fill their IDs and your domain into `server/wrangler.toml`.
   - Fill `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `OSU_CLIENT_ID`, `OSU_CLIENT_SECRET`, `ADMIN_OSU_IDS`, and a 32+ char `COOKIE_SECRET` into `server/.secrets`.

3. **Apply schema & deploy:**
   ```bash
   cd server
   npx wrangler d1 execute bnlog --file=schema.sql --remote
   # Optional initial data: npx wrangler d1 execute bnlog --file=seed.sql --remote
   npx wrangler secret bulk .secrets
   cd ..
   powershell -File .\build.ps1
   cd server
   npx wrangler deploy
   ```
   On Windows with `.secrets` configured, you can use `pwsh -File server\scripts\deploy.ps1` after building.

---

## Security & Secret Hygiene

The following local configuration and credential files are excluded in `.gitignore` and `server/.gitignore` and should **never** be committed:

- `server/.secrets` / `*.secrets*`
- `server/.dev.vars` / `.env*`
- `server/wrangler.toml` (only `server/wrangler.example.toml` is tracked; optional private `SITE_TITLE`, `DEFAULT_BG_*`, `EXTRA_BG_PRESETS`, and `DEFAULT_REQUEST_FORMS` stay local)
- `server/assets/local/` (optional local overlay for personal wallpapers/banners synced into `server/public/` on build without entering Git)
- `server/dev.sqlite*` / `*.sqlite*` / `*.db`
- `backups/` / `server/public/` / `server/.wrangler/`

To guard against accidental commits of secrets, `server/wrangler.toml`, or updated `server/seed.sql` snapshots locally:

```bash
git config core.hooksPath .githooks
```

Note that `npm run sync:local` updates only gitignored `server/dev.sqlite` by default (`server/seed.sql` stays untouched unless `--write-seed` is explicitly passed, which strips private memos, pending/deleted rows, requester metadata, and token caches).

> Built for human maintenance. Live osu! API v2 calls are strictly triggered by explicit user actions, cached in D1, rate-limited under 50 req/min with backoff, and not driven by automated polling or AI agents.

---

## License

Released under the [MIT License](LICENSE).
