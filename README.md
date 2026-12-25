# FinanceHub

FinanceHub is a personal-finance app for Windows and the web, built from a real
household budget rather than a generic template. It keeps a full transaction ledger,
bank and card balances, people and shared spending, recurring bills, provider ledgers and
month-end figures in one place, with the same calculation core behind the desktop app and
the hosted build.

**Download the Windows app:** [latest installer](https://github.com/pauluk83/FinanceHub/releases/latest)
· [all releases](https://github.com/pauluk83/FinanceHub/releases) · [hosted app](https://financehub-uk.pages.dev/)

The installer is unsigned, so Windows may show an unknown-publisher warning. Each
release also attaches `SHA256SUMS.txt` for verification.

## What it does

- **Dashboard** with income, expenses, net, money owed, bills and month-by-month balances.
- **Ledger** for transactions, CSV staging and duplicate review, with locked historical
  months that are never silently rewritten.
- **Accounts and cards** with running balances and statements, plus **People** for money
  borrowed and repaid.
- **Bills** with effective-dated price changes, one-off charges, scheduled totals and
  month-end locking.
- **Provider ledgers** for eight providers: reorder rows, record manual balance anchors,
  track total paid, rename or hide a provider and store a logo with the budget.
- **Budget changelog** recording changes to bills, balances, people and month-end figures.
- **Application changelog** at `#app-changelog` and in Tools, generated from
  [`CHANGELOG.md`](./CHANGELOG.md) on every build.
- **Credential vault** for provider logins: PBKDF2-SHA-256 + AES-256-GCM, unlocked by a
  passphrase that is never sent or synced. On Windows it can be kept in the DPAPI store
  behind Windows Hello, and on the iPhone in the Keychain behind Face ID.
- **Local app lock** for device-only workspaces: a 4–8 digit PIN or Windows Hello, idle
  auto-lock and throttled retries. This is a screen barrier, not database encryption.
- **Starter setup**: answer rent, mortgage or own outright, monthly take-home pay and pay day, benefits, number of bank accounts, and common monthly bills with counts and amounts; get a starter budget (including a mortgage template), add or import accounts, check bills, and see safe to spend in about five minutes.
- **AI assistant** hosted on camelRun: opens with a local money brief and suggested questions, adds a short written summary from the agent, then lets you ask about the budget or get bill or transaction
  changes for approval, and guess import labels. There is no API key to enter in the app;
  the camelRun tenant key stays in the Cloudflare Pages function. Signed-in account
  workspaces verify the Supabase session on the server; local and demo workspaces use a
  random device key.
- **Cloud sync** (optional): Supabase sign-in, whole-document sync, an outbox with
  retries, conflict snapshots and a conflict-review screen.
- **People statements**: device-local read-only statement sign-ins scoped to one person.
- **Backups and restore**: JSON export/import with validation and a safety copy.
- **Menu layout** and theme preferences, with a fixed Tools section.

## Privacy and data

This repository is public, so it contains **no personal budget data**. The real
`data/workbook.json` is gitignored, and builds without it fall back to the blank
`data/web-seed.json`. The hosted app starts from that blank seed; a demo budget is
generated in the browser and never touches an account.

Cloud mode stores the budget in Supabase behind row-level security. Provider credentials
are end-to-end encrypted inside the synced document; the rest of the budget is not
end-to-end encrypted, so treat the hosted deployment as private. See
[`COMPLIANCE.md`](./COMPLIANCE.md) and the security model in [`PLAN.md`](./PLAN.md).

Sign-in uses the public Supabase client configuration in `app/publicSupabase.ts`; a
local `.env` can override it with `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Only
the publishable/anon key belongs in the client; never put a service-role key there. The
app still opens in local or demo mode without a Supabase account.

## Development

Requirements: Node 26 (the TypeScript core runs directly through type stripping) and npm 12
(minimum npm 11.15 for the `.npmrc` install policy and `allowScripts` approvals).

npm 12 blocks remote tarballs and dependency install scripts by default. `.npmrc` allows
tarball URLs declared in this `package.json` (the SheetJS CDN download), and `allowScripts`
approves the reviewed install scripts for esbuild, workerd and electron-winstaller. After
updating one of those packages, review its install script and run
`npm install-scripts approve <package>` to approve the new version.

```bash
npm install
npm run dev:web           # Vite UI at http://localhost:5173
npm run build:web         # production renderer -> dist/
npm run build:web:hosted  # hosted bundle -> dist-web/
npm run desktop           # build the renderer and open the Electron window
npm run dist:win          # unsigned x64 NSIS installer -> release/
npm run dist:store        # x64 AppX Store package -> release-store/ (not published)
npm test                  # full test suite
npx tsc -p app/tsconfig.json --noEmit
```

The AI assistant's agent is hosted on camelRun. Create a tenant key at
<https://run.camelai.com/console/>, add `CAMELRUN_API_KEY` to the gitignored `.env` and run
`npm run ai:setup` once to create the `financehub-budget-assistant` definition. Store the
same value as the Cloudflare Pages secret `CAMELRUN_API_KEY` (Wrangler or the Pages
dashboard) so the hosted `/api/ai/*` function can reach camelRun. Never put the key in a
`VITE_` variable. The server side lives in `functions/api/ai/` and
`functions/_lib/camelrun.ts`.

`npm run extract` re-derives the workbook JSON from the archived spreadsheet, which is
not part of this repository. `node import/migrate.mjs` seeds the local SQLite database and
writes a reconciliation report; that path needs the private workbook.

## Architecture

```
core/engine.ts          pure calculation engine, integer pence, no I/O or clock
core/sync-client.ts     outbox, cursor, retry and conflict planning
app/                    React renderer (views, theme, legal documents)
functions/api/ai/       Cloudflare Pages Functions that call the camelRun agent
functions/_lib/         camelRun agent instructions, prompts and API client
electron/main.cjs       Electron main process, secure store, CSP and navigation lock
db/migrations/          local SQLite migrations
db/migrations/postgres/ Supabase schema, RLS and sync RPCs
scripts/                release, deploy, changelog and GitHub release tooling
tests/                  engine, sync, backup, security and coherence tests
```

All money is integer pence at every boundary. Dates are ISO `YYYY-MM-DD`. The renderer
and the desktop app read the same core, and both report the version from `package.json`.

## Releasing

A release updates web, Windows and the iPhone, then one tag:

```bash
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npm run release -- "Short description of the change"
# in WSL:
cd ios/FinanceHub && xtool dev build
# back in the Windows shell, from the repository root:
npm run ios:package -- --skip-bundle --skip-build
npm run ios:sign        # signed IPA for AppsOnAir / re-sign after the profile expires
npm run ios:install -- --skip-bundle --skip-build   # if the phone is connected and trusted
npm run release:check   # fails on a missing, mismatched or stale iPhone IPA
git add -A -- ':!wack' && git commit -m "…"
git tag v2026.11.9
npm run release:push    # reruns release:check, then pushes main and the tag
```

`npm run release` takes its version from the release date (`YYYY.M.D`), appends the note
to `CHANGELOG.md`, regenerates the in-app changelog, rebuilds the Windows installer and
the hosted bundle, copies the hosted build into the iPhone app, deploys the website and
checks live parity. Later releases on the same day append to the same section. Use
`--no-deploy` when the Cloudflare credentials are unavailable.

Pushing a `v*` tag runs [`.github/workflows/release.yml`](./.github/workflows/release.yml),
which builds the installer on `windows-latest` and attaches two assets to the GitHub
Release:

- `FinanceHub-Setup-<version>.exe` — the dated installer for this release, also used by the app's download link
- `SHA256SUMS.txt` — SHA-256 checksum of the installer

The hosted website no longer carries installer parts. `npm run release:check` verifies the
version, changelog, generated changelog, hosted bundle, and the iPhone bundle plus the IPA
and its provenance sidecar; when a GitHub release exists it also compares its installer
checksum with the local build. Build and package the iPhone app before running it, or the
check fails on the missing IPA. The IPA sidecar records the version, web asset, size and
SHA-256 so a same-version package for an older web build cannot pass. `npm run ios:sign`
uses the xtool identity in WSL to get a fresh development profile for the iPhone's UDID and
writes `release/ios/FinanceHub-<version>-signed.ipa` plus a `.signed.ipa.json` sidecar,
leaving the unsigned IPA unchanged. `npm run release:push` runs the same check and refuses
to push if it fails.

The Microsoft Store package is a separate AppX build, not part of `npm run release`. It uses
the blank seed, disables the GitHub updater and takes a four-part package version. See
[`docs/STORE.md`](./docs/STORE.md) for the identity setup, WACK check and submission steps;
nothing is uploaded by the build.

## Changelog rules

- [`CHANGELOG.md`](./CHANGELOG.md) is the application changelog and is **append-only**. A
  new release adds a dated section at the top; older sections are never renamed, merged or
  removed.
- The **Budget changelog** is different: it is budget data (bills, balances, people and
  month-end figures) stored in the dataset, synced and included in backups. UI-only
  preferences do not create entries.

## Status and limitations

Implemented: the calculation core and workbook parity, the Windows/web UI, cloud sync,
the credential vault, people statements, app lock, year rollover, provider setup and
ledgers, menu layout, legal documents, the two changelogs and GitHub release publishing.

Outstanding: iOS, bank linking, passkeys in the packaged desktop window, packaged-app
checks, a live passkey ceremony test, a throwaway-account deletion test, the owner-gated
Microsoft Store submission and professional review of the compliance drafts. The
pre-rotation conflict history and old backups were purged by the owner on 13 November
2026; the Supabase deletion function and passkey backend were configured the same day.
SQLCipher full-database encryption is deferred; the DPAPI-backed value store remains the
accepted design. Automatic daily restore points and Playwright browser coverage are
implemented. [`PLAN.md`](./PLAN.md) is the single source for the
remaining plan, release gates and the security model.

## Owner and licence

FinanceHub™ is designed, built and owned by **Zane Stanton**. © 2026. All rights
reserved; the source is published for transparency and review, not under an open-source
licence. See the in-app Privacy Policy, Terms of Service and EULA, or
[`COMPLIANCE.md`](./COMPLIANCE.md).
