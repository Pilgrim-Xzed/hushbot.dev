# Agent computer interface — research (2026-10-05)

Research into the "Your dot's computer" screenshot, what runs underneath it, how the
competing agent-computer products work, and a concrete self-host-first blueprint for giving
hush bots the same experience. All load-bearing claims were independently verified by a
second adversarial research pass; items marked *unconfirmed* are inference.

## 1. What the screenshot is

**OpenAI "dots"** — always-on personal agents launched at DevDay on 2026-09-29, each
provisioned with its own persistent cloud computer. The UI strings match OpenAI's docs
verbatim: "Your dot has its own computer and browser in the cloud… open its computer and
select **Take over**. Select **Return control** when you're ready for your dot to continue."
Powered by GPT-6 Astra; first dot included with Pro ($100/$200/$500 tiers) and Business
Premium. It is *not* New Computer's "Dot" (shut down 2025-10-05) and not xAI's Grok Bot
(whose agents are called "bots").

- Docs: https://learn.chatgpt.com/docs/dots · Launch: https://openai.com/index/introducing-dots/

## 2. What the "image" actually is

Not an off-the-shelf sandbox image. Evidence:

- **OS**: plain Linux — Geekbench 7 listings show **Ubuntu 24.04.3** (some user screenshots
  show Debian, so multiple variants likely). VM: 9 vCPU slice of an AMD EPYC 9V74
  (Azure-custom SKU → Azure inferred, *unconfirmed*), ~9.7 GB RAM, 32 GB disk.
- **Desktop shell**: OpenAI-custom, internally called **"Orbit"**. A public crash log in
  github.com/openai/codex/issues/50407 shows `ERROR orbit_os::dock: Cannot start dock
  error=Failed to initialize GTK` — i.e. the floating 3-icon dock is a bespoke **Rust+GTK
  app (`orbit-dock`) running inside the VM**, not Plank/tint2/Xfce, with a separate
  "display stream service."
- **Apps**: Chromium (open-source build, matching the icon; Google Chrome also present),
  a terminal, a file manager — exactly the 3 dock icons — plus a large FOSS userland.
- **Client-side vs in-VM**: the dock is in-VM; the tab strip ("Your dot's computer", `+`),
  the "Your dot has control" bar, the Take over pill, the AI-cursor halo, rounded corners
  and translucency are all drawn by the ChatGPT client around the video stream.
- *Undisclosed*: compositor/WM, icon theme (WhiteSur-like, probably custom-drawn), fonts
  (reads like Inter/SF), streaming protocol (WebRTC plausible).

**Why it feels lightweight but premium**: no stock DE at all — a wallpapered root, one
custom dock, GTK dark theme with controls top-right, Big-Sur-style icons, grotesque type,
a pre-blurred gradient wallpaper (compresses beautifully in a video stream), hi-DPI
rendering, low-latency streaming, and all the glossy chrome drawn client-side.

None of the surveyed sandboxes ship this look by default: E2B Desktop (Ubuntu+Xfce),
Scrapybara (Ubuntu 22.04), Anthropic reference image (mutter+tint2), Bytebot (XFCE),
linuxserver webtops (stock DEs + Selkies), neko (stock images), cua (macOS → controls on
the left, ruled out).

## 3. OpenAI lineage (what to copy)

Operator (2025-01) → ChatGPT agent (2025-07, text browser + GUI browser + terminal in one
cloud VM) → Atlas (local browser agent, discontinued 2026-08) → ChatGPT Work + cloud
browser (2026-07/08) → dots (2026-09). The permission UX converged across all generations:

1. Live narration tied to a live view of the agent's surface.
2. Visible synthetic cursor + branded "agent is driving" styling.
3. Two-button **Take over / Return control** handoff.
4. **Credential firewall**: during takeover the human types directly into the remote
   session; screenshot/observation capture is suspended; the model never sees secrets.
5. Watch mode: sensitive sites (banking, email) require the user's attention; agent pauses
   when the view loses focus.
6. Logged-out, ephemeral, isolated sessions by default; one-tap wipe.
7. Tiered permissions: Always ask (default) / risk-assessed auto-approve / discouraged
   always-allow; consequential actions always separately confirmed.
8. Prompt injection remains unsolved (Atlas memory-poisoning, agent-mode reverse-shell
   research) — narration + confirmations alone do not contain an injected agent.

## 4. Grok Bot (xAI/SpaceXAI)

- **Grok Bot** (beta 2026-08-11): always-on "AI teammates" — messaging-first UX (you chat
  with named Bots like coworkers; Bots coordinate in group threads). One persistent cloud
  VM **shared by all of an account's Bots** (xAI: "do not use separate Bots as a security
  boundary"); each Bot gets its own screen; takeover for logins/2FA; teach-by-screen-
  recording (≤10 min) saved as reusable skills; 1Password integration (per-fill approval).
  Bundled with SuperGrok Heavy / Cursor Ultra. No self-hosting, model undisclosed.
- **Delivery is less custom than dots**: reportedly an Electron app embedding the VM as a
  **noVNC webview** — the visibly cheaper-feeling choice. Dots' custom stream + in-VM shell
  is the differentiator.
- No public computer-use API from xAI as of 2026-10; agent tools API only (web/X search,
  code interpreter, MCP).
- Cautionary tale: **Grok Build** (coding CLI) marketed "local-first" but uploaded entire
  git repos including secrets to a GCS bucket despite opt-outs (killed 2026-07-13, then
  open-sourced). The privacy failure was in the harness, not the model — directly relevant
  to hush's invariants.

## 5. Field-wide UX patterns, ranked by premium-feel contribution

1. Live view + Take over / Return control with a credential firewall (dots, Grok Bot).
2. Scoped permission prompts with memory + independent safety backstop (Anthropic: per-site
   cards, Allow once/Always allow/Deny, classifier that can force a prompt even in bypass).
3. Visible plan + step narration (ChatGPT agent/dots; Manus's live todo).
4. Replay timeline / shareable session record (Manus — the replay is the receipt, and was
   their viral loop).
5. Action overlay + locked page during agent control in headed browsing (Comet) — prevents
   "ghost hands" races.
6. Agent as persistent named teammate reachable like a colleague (Grok Bot, dots in
   Slack/Teams).
7. Parallelism as screens/tabs (one tab per computer; `+` to add).
8. Deliverable files surfaced as first-class artifacts outside the ephemeral VM.
9. Embedded surface in the user's real workflow, not a destination app.
10. Mobile as the approval remote for long-running desktop-class work.

## 6. Blueprint for hush (self-host-first)

**VM layer** — Debian 13 slim (or Ubuntu 24.04 minimal) container; Xorg at 2560×1600 (2×
DPI so streamed text is crisp); **Openbox + picom** (shadows, rounded windows, ~10 MB WM;
whole desktop idles ~250–450 MB before Chromium) — no full DE; distro **Chromium** (never
Chrome) with its own dark frame (controls land top-right exactly like the screenshot) and
phone-home disabled: `--no-first-run --disable-background-networking
--disable-component-update --disable-sync --disable-breakpad --metrics-recording-only
--password-store=basic --force-dark-mode --start-maximized --force-device-scale-factor=2`;
fonts **Inter** (OFL — bundleable) + JetBrains Mono; 3-item dock (Chromium, terminal, file
manager) via Plank now → tiny custom GTK4 dock later (that is literally what `orbit-dock`
is); dock stays **in-VM** so click coordinates stay honest for the agent. Pre-blurred
blue/teal gradient wallpaper baked into the image. WhiteSur icons are GPL-3.0 — install
into the image only, or draw 3 in-house Big-Sur-style SVGs (cleanest).

**Streaming** — primary **m1k1o/neko v3** (Apache-2.0, WebRTC via Pion, <300 ms, synced
audio): its control-token model (request/give/deny/force-release) is a ready-made
agent-vs-human input arbiter, and its client API lets the Electron renderer attach the raw
MediaStream to its own `<video>` and draw all product chrome as DOM. Fallback: **Selkies**
(MPL-2.0; note it now defaults to WebSockets — enable the opt-in WebRTC transport) via
linuxserver's baseimage packaging patterns. noVNC: debug viewer only — WebSocket VNC with
no audio is why cheap agent products feel cheap. Self-hosted coturn; no third-party
STUN/TURN. Clipboard sync gated behind explicit user action.

**Isolation ladder** — Tier 1 (default): rootless Podman/Docker, one per owner (not per
bot), non-privileged, `--shm-size=1g`, read-only rootfs + volume for `/home` (always-on
teammate semantics survive restarts). Tier 2 (multi-tenant): same containers under
**gVisor** (`--runtime=runsc`, no KVM needed). Tier 3 (hostile tenancy): Kata/microsandbox.
Budget per shared machine: 4 vCPU, 8 GB RAM, 2 GB `/dev/shm`, 8–16 GB disk — room for a
browser on each busy screen (OpenAI's 9 vCPU/9.7 GB is lavish).

**Machines and screens** (adopted 2026-10-07) — one machine per owner for each shared
computer type, not one per bot: an owner's Cloud bots share one E2B/Daytona sandbox and
their Local container bots one Docker container or microsandbox microVM. The bots on a
machine share its home, shell and command-line credentials, and browser sign-ins (kept in
step across screens, so signing in once serves them all). Each bot drives its own X
display on the machine, so several work in parallel, one computer task per bot at a time.
Bots stay apart by personality and workspace, not compute. Confidential bots are the
exception: each keeps a cloud machine of its own, with a private model. The owner's own
Mac stays one consent-gated machine with one screen.

**Takeover UX** — single-writer input gateway, fail-closed (never interleave agent and
human events). State machine: `IDLE → AGENT_CONTROL → (Take over) → HUMAN_CONTROL →
(Return control) → AGENT_RESYNC → AGENT_CONTROL`, plus `WAITING_ON_HUMAN` ("Your bot needs
you" + reason) and `PAUSED/DISCONNECTED`. During `HUMAN_CONTROL`: agent paused mid-step,
**screenshot capture and logging suspended** (credential firewall — maps 1:1 onto privacy
invariant 3); on return, agent takes a fresh screenshot and re-plans — never replays queued
actions. Agent cursor: render client-side as a DOM halo from position data, interpolated at
display refresh — the single biggest premium-feel lever (overlay smoothness is independent
of stream latency and can telegraph intent before the click lands). All product chrome
("Your bot's computer" tabs, "has control" bar, Take over pill, rounded corners) lives in
the Electron renderer, styled only with `apps/web/src/tokens.css` tokens.

**Starting points** — `m1k1o/neko` (Apache-2.0, active): streaming + control arbitration +
base images. `selkies-project/selkies` + linuxserver baseimage (MPL-2.0 / use images via
FROM): high-fidelity encoder path and production packaging. `bytebot-ai/bytebot`
(Apache-2.0, **archived 2026-03** — fork as reference): the `bytebotd` in-VM REST input
daemon (click/type/screenshot over HTTP) is the cleanest pattern for the agent loop to
drive the VM; also `e2b-dev/desktop` (Apache-2.0) for the authenticated stream-URL pattern.

## 7. Trust warnings

- `github.com/OpenAI-Dots/OpenAI-Dots` and `github.com/grok-bot-app/grok-bot` pose as
  official downloads and are almost certainly malware distribution. Do not download.
- OpenAI's exact compositor and streaming protocol remain undisclosed; the Orbit evidence
  rests on one public crash log plus Geekbench listings and press teardowns.
