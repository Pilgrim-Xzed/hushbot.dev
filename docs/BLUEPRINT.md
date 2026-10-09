# Hush — Foundation Blueprint (v0)

Hush (hush) is a privacy-first platform for persistent AI bots. Users onboard anonymously
with a random account number; the product collects no email, no name, no PII — ever. Same
product space as Rakazo (persistent AI teammates you own), rebuilt with anonymity as a core
invariant.

This document is the single source of truth for the v0 scaffold. Builders follow it exactly
and report any deviation.

## Naming

- Repo folder: `hush`. Product name: **Hush**; the desktop app is **Hush bot**. Package scope:
  `@hush/*`. Database: `hush`. Electron's profile folder stays `Hush` (`Hush Dev` for unpackaged builds).
- License: Apache-2.0, "Copyright 2026 Hush contributors".

## Stack

pnpm workspaces + turbo · TypeScript strict ESM (`"type": "module"`) · Biome · Vitest ·
Hono + oRPC + zod · Prisma + PostgreSQL · SolidJS 1.9 + Vite + Tailwind CSS v4 · graphile-worker.

Take dependency **versions** and config idioms from a local Rakazo checkout
(Apache-2.0) — read its package.json files and configs.
Write fresh code; copying trivial config (tsconfig flags, biome rules, a compose service)
is fine.

## Ports and env (chosen to avoid other local projects)

web **5175** · api **3102** · postgres host port **5435**.

`.env.example`:

```
POSTGRES_USER=hush
POSTGRES_PASSWORD=
POSTGRES_DB=hush
POSTGRES_HOST_PORT=5435
DATABASE_URL=postgres://hush:REPLACE_WITH_POSTGRES_PASSWORD@127.0.0.1:5435/hush
API_PORT=3102
API_URL=http://127.0.0.1:3102
WEB_PORT=5175
HUSH_REPOS=memory
```

`HUSH_REPOS`: `memory` | `prisma`. `memory` runs the API on in-memory repositories — no
Docker, no database, data lost on restart; the default for a first run (`pnpm install &&
pnpm dev` must work with nothing else installed). `prisma` uses Postgres via DATABASE_URL.

## Privacy invariants (non-negotiable; reviewed adversarially)

1. **No PII.** No email, name, phone, or IP columns anywhere; onboarding collects nothing.
2. **Credentials stored only as hashes.** The account number has 120 bits of entropy, so
   plain SHA-256 is sufficient (no slow hash, no pepper in v0).
3. **The account number is returned exactly once** (the onboard response) and never logged.
   Session tokens are never logged. Logs carry opaque ids only — never request bodies,
   credentials, or user content.
4. **No analytics, no telemetry, no third-party calls** in the core product.
5. **Self-host first.** No hosted vendor is required to run anything.

## Identity spec (`packages/core/src/identity.ts`)

- `encodeAccountNumber(bytes: Uint8Array)`: 15 bytes (120 bits) → Crockford base32 →
  24 chars, formatted `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`. Exposed for deterministic tests.
- `generateAccountNumber()`: `encodeAccountNumber(crypto.randomBytes(15))`.
- `normalizeAccountNumber(input)`: uppercase; map `O→0`, `I→1`, `L→1`; strip dashes and
  spaces; return the 24-char canonical string or throw `InvalidAccountNumberError` on bad
  charset/length.
- `formatAccountNumber(normalized)`: groups of 4 joined with dashes.
- `hashAccountNumber(normalized)`: SHA-256 hex via `node:crypto`.
- Sessions: `generateSessionToken()` 32 random bytes base64url; `hashSessionToken()`
  SHA-256 hex; `SESSION_TTL_MS` = 30 days.

Tests use fixed byte vectors through `encodeAccountNumber` (format, normalization
round-trips, O/I/L confusion mapping, hash stability).

## Domain and repositories (`packages/core`)

Types: `User { id, accountHash, createdAt }` · `Session { tokenHash, userId, createdAt,
expiresAt }` · `Bot { id, userId, name, createdAt }`. Ids via `crypto.randomUUID()`.

Repository interfaces (`UserRepo`, `SessionRepo`, `BotRepo`) grouped as
`Repos { users, sessions, bots }` — only the methods the services need. This interface
protects the real memory/Prisma boundary; add nothing speculative beyond it.

Services (pure functions over `Repos`, clock injected as `now: () => Date`):
`onboard` → `{ user, accountNumber, session }` · `login(accountNumber)` →
`{ token, expiresAt } | null` · `authenticate(token)` → `{ user, expiresAt, renewed } | null`
(sliding 30-day sessions, renewed at most once a day) · `logout(token)` · `createBot` /
`listBots` (always scoped by `userId`).

`createMemoryRepos()`: in-memory implementation used by the API's memory mode and all
unit tests.

## Contracts (`packages/contracts`)

oRPC contract + zod schemas (mirror Rakazo's contracts package shape):

- `health.ping` → `{ ok: boolean }`
- `auth.onboard` → `{ accountNumber: string }` — the only response that ever carries it;
  also sets the session cookie
- `auth.login { accountNumber }` → `{ ok: true }` (sets the httpOnly session cookie)
- `auth.logout` → `{ ok: true }`
- `auth.me` → `{ userId, createdAt, backupConfirmed, team, subscription }`
  (unauthenticated → 401)
- `bots.list` → `{ bots: Bot[] }`
- `bots.create { name: 1..64 }` → `{ bot: Bot }`

Wire `Bot = { id, name, createdAt: ISO string }` (no userId on the wire).

## `packages/db`

Prisma schema (postgres): `User(id @id, accountHash @unique, createdAt)` ·
`Session(tokenHash @id, userId FK cascade, createdAt, expiresAt)` ·
`Bot(id @id, userId FK cascade, name, createdAt)` · index `userId` on Session and Bot.
Generated client under `src/generated` (gitignored). Scripts: `generate`, `migrate`.
`createPrismaRepos(prisma)` implements the core repo interfaces. Commit the schema only —
migrations need a live DB and the foundation stays offline; README says how.

## `apps/api`

Hono + oRPC server implementing the contract. Composition root selects repos by
`HUSH_REPOS`; the `@hush/db` import happens only inside the prisma branch (dynamic
`import()` is allowed there — it is genuinely deferred loading) so memory mode never
touches Prisma. Session cookie (see `apps/api/src/cookies.ts`): `__Host-hush_session` when
secure (`NODE_ENV=production`), else `hush_session_<API_PORT>`; httpOnly, sameSite=lax,
path=/. Listens on `127.0.0.1:${API_PORT}`. Also serve plain
`GET /healthz` → `{ ok: true }`.

Tests (offline, in-process via Hono request injection, memory repos): full flow
onboard (cookie) → me → bots.create → bots.list; wrong number fails; lowercase and
O/I/L-confused input accepted; `me` without cookie → 401; a console spy asserts no log
line ever contains the account number or token.

## `apps/web`

Vite + SolidJS 1.9 + Tailwind v4 (see `docs/solid-desktop-plan.md`). Dev server on 5175 (strictPort), proxies `/rpc` and
`/healthz` to `http://127.0.0.1:3102`. Typed oRPC client from `@hush/contracts`.

Monochrome tokens in `src/tokens.css` (CSS variables: `--background --foreground --muted
--border --destructive`, light + dark via `prefers-color-scheme`); no hardcoded hex
anywhere else. No router dependency in v0 — a small local view-state machine.

Screens, with minimal copy (every visible word is UI):
- **Welcome**: wordmark `hush`; actions `New account` / `I have a number`.
- **Reveal** (after onboard): the formatted number in monospace, a copy button, one line —
  `This is your only key. Save it.` — and `Continue`.
- **Login**: one input that auto-formats as you type; action `Unlock`.
- **Home**: bot list; empty state is just a `New bot` button; `Sign out` as quiet text.

At most 1–2 DOM smoke tests (e.g. Welcome renders both actions); the build + typecheck do
the rest.

## `apps/desktop`

Hush is primarily a desktop app; Electron hosts the same web UI. `@hush/desktop` is the
Electron main process in TypeScript, compiled with tsc to `dist/` (`"main": "dist/main.js"`).
Scripts: `build`, `dev` (`pnpm build && electron .`), `check` (tsc --noEmit), `test`
(vitest run). The window (1280x800) loads `HUSH_WEB_URL` or the default
`http://127.0.0.1:5175` — the web dev server, which proxies `/rpc` to the api.

This boundary is security-sensitive:

- `webPreferences`: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`;
  no preload in v0.
- URL policy as pure exported functions (`src/url-policy.ts`): http only for loopback
  hosts (`127.0.0.1`, `[::1]`, `localhost`); anything else must be https; other schemes
  rejected.
- `setWindowOpenHandler` denies all new windows; external http(s) URLs go to
  `shell.openExternal` only when they pass the same policy or are plain public https;
  `will-navigate` is blocked outside the configured origin.

Offline vitest unit tests cover the URL policy (loopback http ok, remote http rejected,
`file:`/`javascript:` rejected, https ok) and the hardened webPreferences/window options.
No electron-builder or packaging config in v0 — packaging and auto-update are follow-ups.
The app icon set is in place: `assets/icon.png`, `.icns`, and `.ico`, built from the brand
mark by `pnpm icons` (`scripts/build-icons.py`, Pillow). macOS shows the PNG in the Dock,
Windows and Linux carry it on the window, and every window is titled with the product name
`Hush bot` (package.json `productName`, which Electron reads as `app.name`).

## `apps/worker`

graphile-worker wired to `DATABASE_URL`, a task registry with one `heartbeat` task that
logs a line containing no identifiers. Exits with a clear message when DATABASE_URL is
unset. Test: registry contains `heartbeat`; the task function runs offline.

## Root

- `package.json` scripts: `dev` (turbo: api + web), `check`, `test`, `db:generate`,
  `db:migrate`, `format`.
- `turbo.json`: dev persistent/no-cache; check/test depend on `^generate` (mirror Rakazo,
  trimmed).
- `tsconfig.base.json`: strict, `verbatimModuleSyntax` (enforces top-level `import type`),
  `noUncheckedIndexedAccess`, moduleResolution bundler, target es2023, skipLibCheck.
- `biome.json` adapted from Rakazo.
- `.gitignore`: node_modules, dist, .env, .turbo, data, `packages/db/src/generated`.
- `infra/compose/docker-compose.yml`: one postgres service (same image as Rakazo's
  compose), volume `pgdata`, publish `127.0.0.1:${POSTGRES_HOST_PORT:-5435}:5432`.
- `README.md`: what Hush is (3 lines); quick start **without** Docker (memory mode); with
  Postgres (compose up → db:migrate → HUSH_REPOS=prisma); a short privacy-model section;
  layout table.
- `VISION.md`: declarative manifesto, Rakazo-VISION style — anonymous identity, data
  minimization, user ownership, self-host first, no telemetry; persistent bots as durable
  teammates; provider-neutral boundaries for model/computer providers.
- `AGENTS.md`: contributor/agent rules — the five privacy invariants; public-repo hygiene
  (no secrets, no personal data, placeholders in examples); top-level `import type` only;
  colors only via tokens; tests deterministic and offline by default; keep UI copy minimal;
  provider-neutral interfaces for future external services.
- `SECURITY.md`: how to report, credential-handling summary.
- `LICENSE`: Apache-2.0.

## Conventions

- `"type": "module"` everywhere; named exports only.
- Every runtime package has `check` (tsc --noEmit) and `test` (vitest run) scripts.
- Console output only in bootstrap paths ("listening on …"); never request bodies.
- No speculative abstraction beyond the repo interfaces; keep files small.

Builders: create ONLY your assigned paths. When the blueprint conflicts with what
typechecks against real dependency versions, prefer what works and note the deviation.
