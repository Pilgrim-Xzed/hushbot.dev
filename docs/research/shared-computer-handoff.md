# Shared computer: what landed on 2026-10-14 and what the study still asks for

A handoff for whoever continues from `docs/research/grok-dots-hush-study.md`. Ids (W1-03,
D7, …) are the study's. Read the study's §1 "ten moves" and §9 first; this file only says
which of them are done, which decisions are already taken, and what tripped us up.

## 1. Landed (PRs #25, #26, #27 → `dev`)

| Study item | State | Where |
|---|---|---|
| W1-04 shared/exclusive owner lock: bots run in parallel on their own screens, boots outside the lock, one task per bot | done | `packages/core/src/locks.ts`, `packages/db/src/locks.ts`, `computer-signin.ts` (`withSharedComputerLock`), `executor.ts` (`computerTurns`) |
| W1-05 boot on intent, boot steps, E2B session kept alive by real work | done | `apps/web/src/ComputerPanel.tsx`, `screens/Home.tsx`, `packages/adapters/src/boot-progress.ts`, `e2b-computer.ts` |
| W1-03 gate hardening: `install.sh` as the image's install step and the E2B overlay, one digest pin, 409 `challenge` with owner input passing, profile dirs closed to file tools, 38 gated hosts, Auto approve held to `handsOff` | done; the navigation guard (item 5) dropped on purpose | `infra/computer/`, `packages/adapters/scripts/computer-image.ts`, `packages/core/src/computer-tools.ts` |
| W1-01 "sign-in hold reminds after 15 min idle, releases after 60" | done | `computer-signin.ts` (`sweepComputerSignIns`), migration `20261014020000_computer_sign_in_idle` |
| W1-01 "land the in-flight work" | landed as one checkpoint commit (`2656771`), **not** split into reviewed PRs; see §3 | — |
| D7 GitHub token scope | decided by code: the connection grant mints only for repositories the owner can write to; "readable for review" is not implemented | `packages/adapters/src/oauth/github-app.ts` |
| Image | `docker.io/xzed/hush-computer:v0.0.8@sha256:f7c9f369…` published 2026-10-14 evening (same packages and config as v0.0.7 `e8bb5bdd…`; only `control.py` and `browser.py` changed: the `OWNER_ONLY_HOSTS` gate in every run, `/v1/restart`, `/v1/signout`, the bridge's clear). Pin in `packages/adapters/scripts/computer-image.ts`; E2B template `hush-computer` rebuilt from it the same evening. Next image is v0.0.9: never re-point a published tag. | `infra/computer/README.md` |
| Infra | Cloud SQL flag `client_connection_check_interval=10000` applied by hand (`terraform apply`, 0/1/0) | `infra/gcp/terraform/sql.tf` |
| Releases | desktop 0.6.0 (notes in `apps/desktop/CHANGELOG.md`); landing page says one shared computer, a screen per bot, one sign-in | — |

## 2. Designed and owner-approved, not implemented

**W2-14 Settings → Computer** — Restart desktop (in-VM `POST /v1/restart`), Sign out of all
sites (in-VM `POST /v1/signout`: quit browsers, remove `~/.config/chromium*`, clear the cookie
bridge), Reset computer (provider-side: E2B `Sandbox.kill` + fresh create; typed word `reset`;
copy says files and sign-ins are lost). Three owner-only RPCs take the exclusive owner key only
for the hold check, the desktop/busy checks, the one short step and `control.reset`; boots run
outside the key. The full design, reviewed twice, is `docs/research/settings-computer-design.md`.
Owner decisions already taken: E2B only (no Daytona methods), in-VM routes accepted even though
a bot shell can reach them (it can already do the equivalent by hand), nine i18n keys, no
snapshot before reset.

## 3. Things the checkpoint landed that the study said to hold

The in-flight work in `2656771` went to `dev` unreviewed. The study's §9.1 asked for these to be
finished or kept out; they are live now and need a decision each:

- **(i) Attended browser posting** — the bot itself presses Post on X and LinkedIn
  (`packages/core/src/marketing-tool.ts`, `item-tools.ts`, `instructions.ts`). X's developer
  guidelines treat browser automation outside the API as grounds for suspension. **W1-02**
  (owner-submit posting sessions) is the replacement and is now the most urgent item.
- **(j) `apps/desktop/src/claude-fonts.ts`** reads another vendor's installed fonts (D8). Drop it.
- **(e) Coding engine** — present but `code_task`/`code_status`/`code_cancel` are offered only
  when `deps.codingRunner` is configured (PR #27). The rest of **W1-11** is open: worker queue +
  `onChanged`, the `infra/coding` template build script with a pinned OpenCode checksum, tests
  for the runtime path, the gateway URL behind an adapter, the stale `present_coding` reference,
  `openPr` bound to `patchDigest`, the study doc's status.
- **(d) Repository SEO workflow** — live; W1-01's terminal timeout for changes stuck in
  merged/deployed and the merged repository binding (W3-08) are open.
- W1-01 leftovers still open: "Prepare a fix" localised instruction, `setupPending` stored
  instead of loading history, a `ChatDocuments` index per chat, a separate queue lane for
  `publish.deliver`, the ~50 Biome errors in checkpoint files (none in computer/lock files).

## 4. Remaining roadmap, in the study's order

**Wave 1** (each S–M): W1-02 owner-submit posting (urgent, see §3) · W1-06 Needs you across
bots, OS notifications for every bot, dock badge, hide-on-close · W1-07 one round trip to a
usable app (bootstrap RPC, cached status, paged `chat.get` carrying the computer snapshot,
prefetch, mounted Teams) · W1-08 cheaper model steps (`prepareStep` keeps the last 2–3
screenshots, JPEG observations, static-first prompt prefix, parallel pre-model reads) ·
W1-09 `web_fetch` through SafeFetch and an intro that promises only what works · W1-10 CMO quick
fixes (Measure in code, Content without a boot, "Not yet" labels, UTM at proposal time, one Feed
bundle RPC, stale copy, "Autopilot on" only with a mandate) · W1-11 rest (above) · W1-12
request-count budget tests.

**Wave 2:** W2-01 steer a working bot + a Routines lane (the most visible gap vs Grok; needs D5)
· W2-02 routines, reminders and watches from chat with run caps in code (needs D13) · W2-03
platform-rules registry and per-account caps (needed before X autopilot on real accounts; D2/D3)
· W2-04 engagement desk · W2-05 results loop · W2-06 onboarding that fills every page (D6: keep
the conversation) · W2-07 approve the week, Away mode, connection health · W2-08 bot management
· W2-09 approvals that park, Always-allow in code · W2-10 account-safety sentinel · W2-11
competitor and launch watch · W2-12 faster computer steps and owner drag/hold/paste · W2-13
context compaction and per-bot notes · **W2-14 Settings → Computer (designed, §2)**.

**Waves 3–4** as written in the study §9.4–9.5 (Bluesky/Threads, media pipeline, files in and
out, templates, read-the-page and teach, phone path, non-blocking delegate, site fixes that ship,
mail drafts, search and shortcuts; then Instagram/YouTube/TikTok, browser identities, GEO sweep,
MCP surface, Windows/Linux builds, repurpose, origin-bound secret fill).

**New since the study, from the gate work:** a **uid split for bot shells**. The hands-off gate
and the lifecycle routes guard against a run's mistakes, not against the model: shells share
uid 1000 with the X displays (Xvfb runs `-ac`), the cookie-bridge socket and the browser
profiles. Until shells run under a second uid (needs a supervisor that can drop `CAP_SETUID`
per child, or the provider running shells as another user), nothing on the machine is a
boundary. Recorded in `infra/computer/README.md`.

## 5. Decisions: taken and open

Taken: D1 no bot ever presses Post from the browser (W1-02 implements it) · D6 conversational
onboarding stays · D7 writable-only grant (code) · D14 one CMO with slots · D15 no bot names in
OS notifications · Reset = fresh machine with a typed word · E2B only · all bots pause during
one bot's sign-in · hold: remind 15 min, release 60 min.

Open: D2 X autopilot on real accounts (behind a flag until consent v2 and prices) · D3 X read
pricing and owned metrics · D4 hosted vs self-host per platform app · D5 where scheduled CMO
output appears · D8 drop the font reader (recommended) · D9 third-party credentials for page
fills · D10 paid media · D11 browser identities per client · D12 presence beyond Hush · D13
daily run caps per plan.

## 6. How to work here without losing a day

- **Run the whole `pnpm test` as CI does before pushing** (`.github/workflows/dev.yml` gates the
  deploy on `pnpm check` and `pnpm test`). Targeted suites missed a lock regression on
  2026-10-14. With a dirty worktree, test a clean one:
  `git worktree add --detach <dir> <branch> && cd <dir> && pnpm install --offline && pnpm exec turbo test`.
- **Codex may be working in the same worktree** (`~/.codex/worktrees/cmo-bot-template/hush`).
  Stage commits by explicit path, never `git add -A`; expect foreign files in `git status`.
- **Image publish:** `pnpm computer:publish docker.io/xzed/hush-computer:vX.Y.Z` (builds
  linux/amd64, pushes, prints the digest), move `COMPUTER_IMAGE` in
  `packages/adapters/scripts/computer-image.ts`, then `E2B_API_KEY=… pnpm computer:e2b-template`.
  Never re-point a published tag; the next is v0.0.8. `infra/computer/smoke.sh` needs Docker.
- **Terraform:** ADC expires; use `GOOGLE_OAUTH_ACCESS_TOKEN=$(gcloud auth print-access-token)`
  with `CLOUDSDK_BILLING_QUOTA_PROJECT=CURRENT_PROJECT`; `backend.hcl` and `terraform.tfvars`
  are gitignored (copy from the main checkout); plan, show, apply separately.
- **Releases:** every push to `dev` cuts a desktop release; a new `## x.y.z` section in
  `apps/desktop/CHANGELOG.md` names it, otherwise it is a silent patch ("Fixes and
  improvements."). Never backfill a released version. PR #24 (CMO wave 3) still claims 0.6.0 and
  must renumber to 0.7.0.
- **Dev servers for a worktree:** `.claude/launch.json` entries `hush-dev-shared` (no keys) and
  `hush-dev-shared-e2b` (sources `~/Desktop/hush/.env` — the preview tool's shell cannot read
  it; a filtered, gitignored `.env` in the worktree works). The dev Electron runs as
  `com.github.Electron`.
- The study's line numbers drifted during the day; trust `grep`, not the citations.
