# Why the bot computer is slow and soft, and what to ship

**Status (2026-10-16, branch computer-speed):** stages 1 and 2 and the observe half of
stage 3 are implemented: the viewer wakes on the bot's actions and draws frames 1:1
(`apps/web/src/lib/computer-stream.ts`, `ComputerPanel.tsx`); the control server holds
`/v1/frame` until the screen changes, clicks without the 100 ms sleep, scales with LANCZOS
at full chroma, serves a 1920 tier, and takes `format: "jpeg"` and `settleMs` on observe
(`infra/computer/control.py`); the bot's own look is a JPEG that waits for the screen to
settle after input (`packages/core/src/computer-tools.ts`). An adversarial review then
tightened it: the 1920 tier only for views a 1440 frame would stretch by a quarter, a
desktop renderer against an older API falls back to 1440, revisions of the same pixels
share one raw grab, only input speeds the re-read tick, holds are capped and end when
their client leaves, and the API re-reads the bot's owner after a hold. Not done: batched
actions with a per-action takeover check (3c), the per-step timing readout (3d), a settle
that knows the pre-input screen, the push relay (stage 4) and video (stage 5). Rollout:
deploy the API and web first, then rebuild the E2B template; existing sandboxes keep the
old runtime until replaced.

Study date: 2026-10-16. Repo state: `dev` at 77946bc with other sessions' uncommitted edits. Everything below was read from the code at the cited lines or measured in the scratchpad; sandbox-side CPU figures are Mac and arm64-Docker numbers scaled 2-3x, flagged where they are estimates. No E2B sandbox was instrumented during this study.

## Verification coverage

Five readers (capture, network, viewer, bot loop, infra) produced 54 findings. The 16 with the most evidence were each attacked by two independent verifiers, one for code correctness and one for magnitude: 14 held, 1 is contested (HTTP/1.0), 1 was refuted (X-server contention). Of the other 38, most restate one of those 16 from another reader; the ones that do not are listed under "Unverified leads" in section 6 and carry no verdict. Line numbers are from the working tree on 2026-10-16 and will drift.

## 1. Summary

1. **The live view is a serial poll through a geographic dogleg.** Each frame is one full Owner -> Cloudflare -> us-central1 API -> E2B -> back round trip, and the client never has a second request in flight (`apps/web/src/lib/computer-stream.ts:539`, `:647`). Warm, that is 0.33-0.45 s per frame, so the screen runs at **~2-3 fps** while it changes, 0.4-1 fps when the API is cold.
2. **Nothing wakes the poller when the bot acts.** `handle_act`'s wake reaches only the unused legacy stream (`infra/computer/control.py:1145`, `:973`); the client's `refresh()` has one caller, the owner's own input (`apps/web/src/ComputerPanel.tsx:893`); after a quiet screen the poll backs off to 250 ms (`computer-stream.ts:572-574`). A change the bot makes shows **~0.5 s late on average, up to ~1.2 s**; the owner's own click takes 0.7-0.9 s to show.
3. **The bot's own step has fixed waste on top of the model turn.** Every click sleeps 100 ms inside xdotool (`control.py:695-697`; measured 115 ms vs 15 ms), every action is its own HTTPS request (`packages/core/src/computer-tools.ts:298-304`), and every observe is a 40-75 ms LANCZOS + PNG encode shipping 0.3-0.6 MB (`control.py:867-875`). Together ~0.3-0.6 s per step, under a model turn that is seconds.
4. **Resolution is mostly geometry, then a lossy pixel chain.** The whole 1920 px desktop is drawn into a ~425-620 CSS px pane, so 16 px web text is **5-8 CSS px** tall; no encoder fixes that. On top, the frame is resampled three times and encoded q80 4:2:0 (~5.5 dB lost), and the expanded view gets a 1440 frame upscaled 2x because 1440 is the cap in three places.
5. **Ship first:** stage 1 today, web only (wake the poller on the bot's action events, draw the frame 1:1). Then stage 2 in one image rebuild (click `--delay 0`, a long-poll `/v1/frame` woken by input, LANCZOS + 4:4:4, a 1920 tier for the expanded view, PNG level 1 for observe). Expected: bot change visible in ~0.25-0.4 s instead of ~0.5-0.8, owner click ~0.35-0.55 s instead of 0.7-0.9, +5 dB in the default pane, +9-14 dB expanded, idle traffic ~20x lower. Frame rate while scrolling stays ~2-3 fps until a push relay (stage 4), which is only worth building if that still feels slow.

## 2. How the live view works today

The pilot never uses the push stream: the E2B adapter implements `frame()` (`packages/adapters/src/e2b-computer.ts:658`), and the web client only falls back to `/stream` on a 501 (`computer-stream.ts:557-562`). What runs is this, once per frame, strictly in sequence:

```
browser, owner
  | GET /computers/:botId/frame?maxWidth=1440&after=<rev>         computer-stream.ts:549-551
  v Owner -> Cloudflare -> GCLB -> API pod (us-central1)           ~110-125 ms one way (220-250 ms RTT warm)
API
  | sessionOf: sessions.findByTokenHash, users.findById           app.ts:504; services.ts:121,130     ~2-6 ms
  | bots.findById                                                 app.ts:506                          ~1-3 ms
  | computer.frame -> cached sandbox handle, no E2B API call      e2b-computer.ts:658, :377
  v undici GET https://7070-<id>.<domain>/v1/frame                computer-control-client.ts:544       ~20-35 ms one way
control.py, sandbox
  | lock; XGetImage 1920x1200; .convert copy; BILINEAR -> 1440;
  | ImageChops.difference vs cached base                          control.py:1064-1076                 ~16 ms Mac, est. 35-50 ms sandbox
  | 204 if unchanged, else patch or full JPEG q80 4:2:0           control.py:1080, :1091-1096          +2 ms JPEG
  ^ HTTP/1.0 reply, connection closed                             control.py:1353 (no protocol_version)
API
  | isSessionValid: sessions + users again                        app.ts:729; services.ts:148-150     ~2-6 ms
  | copy bytes, 204 or 200                                        app.ts:740, :750
  ^ API -> Cloudflare -> owner                                    ~110-125 ms one way
  |                                                               + 65-240 ms serialization for a 160-300 KB full frame at 10-20 Mbps
browser
  | read body, createImageBitmap, drawImage onto a 1920x1200 canvas,
  | CSS shrinks the canvas into the pane                          computer-stream.ts:606-636; computer.css:364-368   5-20 ms
  | next request after max(0, 34 - elapsed) = 0,
  | or after 100 -> 150 -> 225 -> 250 ms when the reply was 204   computer-stream.ts:647, :572-574
```

| Per-frame chain, warm from the owner's network | Time |
|---|---|
| 204 or small patch | 0.33-0.45 s |
| Full 1440 frame (any scroll or page load, `control.py:1091`) | 0.40-0.65 s |
| Cold or busy API (given 0.3-1.5 s RTT, E2B proxy TTFB spikes to 1.2 s measured) | 0.9-2.5 s |
| Quiet-screen poll period (chain + 250 ms backoff) | 0.55-0.70 s |

Of a warm 204 poll, ~290-320 ms is pure transit, ~5-15 ms is database, ~35-50 ms is sandbox CPU, the rest is decode and draw. Transit dominates by 3-4x over everything else combined.

## 3. Why it is slow

### 3.1 Serial request -> decode -> draw loop: frame rate = 1 / round trip (confirmed)

**Claim.** The viewer never has more than one frame request in flight, and schedules the next only after the previous body is read, decoded and painted. The frame period is therefore the whole chain, and `FRAME_INTERVAL_MS = 34` never limits anything from the owner's network.

**Evidence.** `computer-stream.ts:539` returns if `inFlight === current`; `:540` sets it; `:659` clears it in `finally`. `:549` fetch, `:606` `await frameBytes`, `:610` `await decodeBitmap`, `:627/:636` draw, then `:647` `scheduleFrame(current, Math.max(0, FRAME_INTERVAL_MS - (Date.now() - started)))` with `started` taken at `:542` before the fetch. `refreshCurrent` (`:671-679`) only sets `wakePending` when a request is in flight. One stream per pane (`ComputerPanel.tsx:793`). The watchdog is 30 s per request (`:254`, `:547`) and the control client's timeout is also 30 s (`computer-control-client.ts:94`, `:540`), so one stalled request freezes the view for up to 30 s with nothing to recover it.

**Magnitude.**

| State | Period | Frame rate |
|---|---|---|
| Patch frames, warm | 0.31-0.57 s | 1.7-3.2 fps |
| Full frames, warm | 0.35-0.8 s | 1.2-2.9 fps |
| Cold or busy | 0.5-2.5 s | 0.4-2 fps |

**Verification notes.** Three independent readings agreed on the structure. The arithmetic depends on the owner's round trip: the given 220 ms, 215-276 ms measured over a reused HTTP/2 connection to `/healthz` today, and 380-500 ms in one earlier series on this Mac. Every value puts the chain far above 34 ms.

### 3.2 Nothing wakes the poller on the bot's actions; the 204 backoff adds a lottery (confirmed)

**Claim.** `handle_act` wakes only the legacy `/v1/stream` loop; `/v1/frame` is pull-only; the client's `refresh()` fires only for the owner's own input. After a 204 the client waits 100, 150, 225, then 250 ms, so a bot change on a quiet screen waits for the next grab plus one return leg.

**Evidence.** `control.py:1145` `screen.broadcast.wake()` sets the Event at `:919-922`; its only waiter is `ScreenBroadcast._run` at `:973`. `ScreenFrames.capture` (`:1062-1080`) grabs, diffs and returns 204 synchronously; no Event, no wait. `computer-stream.ts:289-291` constants; `:568-575` the backoff, asserted by `computer-stream.test.tsx:822` (`[100, 150, 225, 250, 250]`). `grep -rn ".refresh(" apps/web/src` finds one caller, `ComputerPanel.tsx:893`, inside `flush()` gated by `forwarding` (`:887`). The bot's `computer.action` events already reach the client (`apps/web/src/lib/chat-state.ts:195-212`) and are used only for the cursor and activity ticks (`ComputerPanel.tsx:394-401`, `:839-844`).

**Magnitude** (simulation of a change landing at a uniform point in the poll cycle, chain 300-400 ms, 250 ms backoff):

| | Mean | p50 | p90 | Max |
|---|---|---|---|---|
| Bot change -> visible, quiet screen | 0.43-0.53 s | 0.42-0.53 s | 0.64-0.78 s | 0.70-0.85 s |
| Of which the missing wake costs | ~0.3 s | | | |
| Of which the 250 ms backoff alone costs | +125-145 ms | | | +250 ms |
| Unavoidable floor (capture + return leg + decode) | 0.15-0.2 s | | | |

Worst cases on the L4 model that includes a full-frame transfer: ~0.8-1.2 s warm, 2-3 s cold. While idle the viewer makes ~1.5-2.5 useless 204 polls per second, each costing five database reads and a full grab, resize and diff on the sandbox.

**Verification notes.** The original claim of "2-4 useless polls per second" was corrected to 1.5-2.5: the backoff is added after the round trip, not instead of it. The wake-on-action fix recovers only ~80-150 ms mean from the owner's network, because the `computer.action` event itself arrives ~150-170 ms after the pixels change. A caret blinking in a focused text field keeps the poller at the 100-150 ms delays and halves the penalty.

### 3.3 The API is a synchronous proxy with five database reads per poll, 204s included (confirmed, low weight)

**Claim.** Every `/computers/:botId/frame` runs `authenticate` (two reads), `bots.findById`, the upstream fetch, then `isSessionValid` (two more reads) before it can even return a 204.

**Evidence.** `app.ts:498-507` (`ownedScreen` -> `sessionOf` -> `authenticate`, then `bots.findById`), `:726` `await computer.frame`, `:729` `isSessionValid`, `:740` the 204 return after it. `services.ts:121,130` and `:148-150` are plain `findUnique` calls over a pg pool of `max: 4` (`packages/db/src/client.ts:6`). Surface `local` adds two `localGrants.findByBot` reads (`:511`, `:733`). `cache-control: no-store` (`:503`) so nothing upstream short-circuits. The 1-replica, 500m-CPU pod (`infra/gcp/k8s/10-api.yaml:32`, `:121-126`) runs the model loop in the same process.

**Magnitude.** Loopback measurement of the exact five-query sequence through `createDb`: 1.76 ms p50, 2.61 ms p95. Production estimate ~5-15 ms warm, 25-50 ms when the g1-small Cloud SQL or the pod is busy. That is 1.5-4 % of a poll and ~10 queries/s per open screen. Not visible to the owner on its own; it matters as load on the single pod and as the reason a long-poll must still re-validate after a hold.

**Verification notes.** The "cold API latency compounds this" part of the original finding was refuted: the only cold DB cost is a one-off TLS reconnect after the pool idles out, which continuous polling never triggers.

### 3.4 An unchanged-screen poll still pays grab + copy + resize + diff (confirmed, CPU not latency)

**Claim.** `capture` always grabs 1920x1200, copies it, BILINEAR-resizes to the tier and diffs the resized image before discovering nothing changed.

**Evidence.** `control.py:1067` `grab_screen(...).convert("RGB")` (a copy; `ImageGrab` already returns RGB), `:1070-1071` resize whenever `width < image.width`, which is always since `FRAME_WIDTHS` tops at 1440 (`:124`, `:674`), `:1076` diff, `:1080` the 204. The legacy loop shows the cheap alternative at `:956-957`: `tobytes()` plus `!=`.

**Magnitude** (measured inside `hush/computer:local`, Pillow 9.4, real Xvfb):

| Step | ms |
|---|---|
| ImageGrab.grab(xdisplay) 1920x1200 | 4.7-5.2 (17.9 in one run with a text-heavy page) |
| convert copy | 0.2 |
| resize 1920 -> 1440 BILINEAR | 6.6-6.9 |
| difference + getbbox at 1440x900 | 2.0-3.4 |
| Whole idle 204 path | 13.5-17.5 (median 15.7) |
| Same with grab + tobytes + `==` | 6.3 |

~9.4 ms (60 %) per idle poll is avoidable. At 1.5-2.5 polls/s that is 2.4-4 % of one vCPU at Mac speed, 5-11 % if the sandbox vCPU is 2-3x slower. Background CPU on the shared box, not latency the owner can see.

### 3.5 Transit is the floor nobody prices (confirmed, out of scope for code fixes)

Measured from a client on the owner's network: `/healthz` on `app.oaksignal.io` cold 299 ms, then 215-276 ms TTFB on a reused connection (`app.hushbot.dev` does not resolve yet, PR #55). The E2B proxy hosts resolve to a Google front end (`via: 1.1 google`), ~250 ms from the owner's network. Regions nearer the owner measured well under half of the ~300 ms to a sandbox. ~130-160 ms of every frame is one-way transit regardless of transport; only moving the relay or the sandboxes changes that. Noted, not planned here.

### Contested

| Finding | What is agreed | What is disputed | Verdict |
|---|---|---|---|
| **HTTP/1.0 control server and undici's 4 s idle close** (`control.py:1353-1355` sets no `protocol_version`; `e2b-computer.ts:303` uses bare `fetch`, undici default `keepAliveTimeout` 4 s) | Mechanism is real: Python closes every connection, one thread per request; the API's idle connection to the E2B edge drops between model steps | Cost of the reconnect: 60-150 ms if TLS terminates in US West, 5-15 ms if it terminates at the in-region Google front end (the `via: 1.1 google` evidence says it does) | Real but ≤1 ms for HTTP/1.0 itself and probably ~5-15 ms per first request after a >4 s gap; ship `protocol_version = "HTTP/1.1"` only as a free rider with a `close_connection` guard on body-skipping exits, never for the latency |

### Ruled out

| Finding | Why it is not a cause |
|---|---|
| X-server and lock contention between viewer polls and the bot's observe (F10) | Reproduced in the image with an animating Chromium page: a poller paced like a distant viewer (~3/s) added +0 ms p50/p90 to observe; only a 33/s loopback poller moved it by +4/+11 ms. The lock does serialize two viewers of one screen, but the app mounts one stream per session (`ComputerPanel.tsx:793`). |
| Old screenshots inflating every model call | `packages/adapters/src/model-runtime.ts:22`, `:63`, `:161-196` trim to two screenshots per surface in `prepareStep`. Bounded already. |
| `FRAME_INTERVAL_MS = 34` pacing | Every warm chain is ≥300 ms, so the delay at `computer-stream.ts:647` is always 0 from the owner's network. It only matters on localhost. |
| Cold-pod latency multiplying per poll | One-off reconnect cost; see 3.3. |
| The E2B control-plane API on the warm path | The sandbox handle is cached (`e2b-computer.ts:370-371`, `:377`); `egressed.ready` is a Map hit once covered. |
| Cloudflare -> GCLB -> Node per-request handshakes | Keep-alive held at 620 s (`apps/api/src/hosting.ts:40`, `index.ts:127`). |
| The patch path being broken | Works as designed: sub-1 KB PNG patches for a ticking clock, full JPEG only when more than half the frame changed (`control.py:1091`). |
| WebP as a cheaper frame codec | 19-70 ms per frame in Pillow (method 0 to default), versus 2 ms for JPEG. |
| JPEG q90 | +31 % bytes for +0.3 dB on the link that is the bottleneck. |
| neko/WebRTC as a latency win from the owner's network | Both ends are NATed (sandbox behind E2B's proxy, home links usually behind carrier NAT); every session would relay through a TURN that does not exist (`infra/gcp/terraform/egress.tf` admits only TCP 443) and would sit where the API hop sits. Saves ≤30 ms one way. |

## 4. Why the resolution is poor

### 4.1 Geometry: a 1920 px desktop at 0.22-0.32 scale (confirmed, the largest part)

**Claim.** The pane always shows the entire 1920x1200 screen with no zoom, so at the default split the owner's text is 5-8 CSS px tall and no encoder can change that.

**Evidence.** `control.py:90-91` `SCREEN_GEOMETRY = "1920x1200x24"`, 144 dpi; `infra/computer/desktop/etc/chromium.d/90-hush:7` `--force-device-scale-factor=1.5`, window 1147x667 DIPs (1720x1000 px). `apps/web/src/lib/computer-share.ts:3-5,10` default share 44 %, min 28, max 75, chat floor 420 px; `computer.css:39-40` pane width, `:336` 8 px stage padding, `:346` width also bounded by `100cqb * 1.6`, `:353` 16/10, `:364-368` canvas `object-fit: contain`. Sidebar `--sidebar: 268px` (`apps/web/src/bot-chat-list.css:2`). Electron window default 1280 wide (`apps/desktop/src/window-options.ts:62`). The canvas is sized to `meta.screen` and the whole frame is drawn onto it (`computer-stream.ts:634-636`, `:351-352`); no crop or zoom exists in `ComputerPanel.tsx` or `computer.css`.

**Magnitude** (16 CSS px web text = 24 px on the 1.5x virtual screen):

| Window | Frame width, CSS px | Scale | Glyph height, CSS px | Same with a 1440x900 screen at 1.5x |
|---|---|---|---|---|
| 1280 default | ~425 | 0.22 | 5.3 | 7.1 |
| 1512, 14" maximized | ~526 | 0.27 | 6.6 | 8.8 |
| 1728, 16" maximized | ~622 | 0.32 | 7.8 | 10.4 |
| Share dragged to its ~66 % cap at 1512 | | | ~10 | |
| Expanded | | | ~15 | |

A 1440x900 screen at the same 1.5x also lifts the model's observe scale from 0.67 to 0.89 (16 -> 21 px glyphs in the 1280-wide screenshot at the same token cost). It does **not** cut cost: the live frame is already encoded at 1440 and observe at 1280, so JPEG and PNG time and bytes stay the same (bytes rise ~4-10 % on sharper content); only the X grab (-44 %) and the 1920 -> 1440 resize (7 ms, gone) shrink. Trade-off: the browser window becomes ~830-960 DIPs, under the common 1024 px breakpoint, so many sites switch to tablet layouts. A product decision, not an engineering one.

**Verification notes.** The 44 % default is also below the ~60 % share the pane was first designed for. Honouring that alone moves glyph size by about a third with no sandbox change.

### 4.2 Three resamples and q80 4:2:0 (confirmed, ~5.5 dB)

**Claim.** The frame is BILINEAR-shrunk 1920 -> 1440 on the server, stretched 1440 -> 1920 onto the canvas, then shrunk again by CSS, and encoded with libjpeg's default 4:2:0 chroma at q80.

**Evidence.** `control.py:1071` `Image.Resampling.BILINEAR` (and `:983` for the legacy stream); `:114` `STREAM_JPEG_QUALITY = 80`; `:994-997` no `subsampling` kwarg, which Pillow maps to libjpeg's default. Verified: a q80 save reopens with `get_sampling() == 2` (4:2:0) on Pillow 9.4 and 11.0; `subsampling=0` gives 4:4:4. `computer-stream.ts:284-287` picks the 1440 tier for any DPR-2 pane over 480 CSS px; `:634-636` sizes the canvas to `meta.screen` and `drawTo` stretches the 1440 frame over it (`:351-352`); patches are scaled by `screen/width` (`:628-631`); `computer.css:364-368` shrinks that canvas into the pane.

**Magnitude** (PSNR on a real 1920x1200 Chromium capture against a single-resample reference, reproduced to the hundredth by two scripts):

| Chain, at a 1300 device px retina pane | PSNR dB | Full-frame bytes |
|---|---|---|
| Current: BILINEAR, q80 4:2:0, via 1920 canvas | 25.81 | 160 KB |
| Same, drawn 1:1 on a frame-sized canvas | 27.90 | 160 KB |
| LANCZOS, q80 4:2:0, 1:1 | 30.84 | 177 KB |
| LANCZOS, q80 4:4:4, 1:1 | ~31.0 | ~195 KB |
| LANCZOS, q90 4:4:4, 1:1 | 31.36 | 255 KB |
| Native 1920, q85 4:4:4 | 33.03 | 327 KB |

Attribution of the +5.5 dB: drawing 1:1 +2.1 dB (free), LANCZOS +2.9 dB (+7.3 ms per changed frame in the image, +10 % bytes), 4:4:4 at q80 +0.2 dB globally and +1.75 dB on coloured text and links (+10 % bytes), q90 +0.3 dB for +31 % bytes. Text-edge energy rises from 75 % to ~95 % of the reference. Same ~+5.4 dB on a DPR-1 pane at the 960 tier.

**Verification notes.** The dB values model the compositor's downscale as bilinear; under a box filter the 1:1-canvas gain nearly vanishes, under LANCZOS it grows. Chromium samples a canvas layer with GL bilinear, so the model is right, but the figures are approximate. The 1:1 canvas needs the pointer mapping at `ComputerPanel.tsx:832` and `:922` to use the screen size as `natural`; `apps/web/src/lib/computer-input.ts:22-57` already takes it independently of the canvas backing store.

### 4.3 The 1440 cap: expanded view gets a 1440 frame upscaled 2x (confirmed)

**Claim.** `maxWidth` is capped at 1440 in three places, so the expanded retina view (~2460-2900 device px) receives 1440 px upscaled 1.5-2x through two resample stages.

**Evidence.** `control.py:122` `STREAM_MAX_WIDTH`, `:124` `FRAME_WIDTHS = (640, 960, 1440)`, `:674` snaps any larger request down; `packages/contracts/src/computer-frame.ts:4` `COMPUTER_FRAME_MAX_WIDTH = 1440`, `:11` request max, `:18` meta width max (so `app.ts:723` 400s a 1920 request and `:748` 502s a 1920 frame); `computer-stream.ts:284-287`. `computer.css:632-636` expanded pane at 100 %. Typical hardware: a 16-inch retina laptop, 1728x1117 at DPR 2 (expanded ~2872 device px, 1.99x upscale) and a 3440x1440 external at DPR 1 (expanded ~2106 px, 1.46x). The default 44 % panes (1292 and 1396 device px) are at ~1:1 on the 1440 tier, so the cap is not the problem there.

**Magnitude.** Expanded view +9 to +14 dB from a 1920 tier (22.7-25.1 -> 32-36 dB across two synthetic runs). CPU per full frame drops, 13.2 ms -> 9.0 ms at q80 (no resize; diff 5.3 + JPEG 3.7). Bytes per full frame 1.8x at q80 4:2:0 (218 -> 394 KB synthetic), 2.5x at q85 4:4:4, on every scroll and page-load frame, so expanded-view fps during scrolling roughly halves at 10 Mbps. `FRAME_CACHE_BYTES = 12 MiB` (`control.py:126`) holds one 1920 entry (1920x1200x4 = 9.2 MB at `:1102`), so a second viewer or any aborted response would degrade to full frames every tick; it must rise to ~28 MiB with the tier.

**Verification notes.** The original finding also blamed the 960 tier for DPR-1 panes of 650-960 px. Refuted: a native 1920 frame through the compositor's bilinear downscale scores no better there; 6 of the 7 dB gap at a 960 px DPR-1 pane is the stretch through the 1920 canvas plus BILINEAR and 4:2:0, all fixed by 4.2 at the 960 tier.

## 5. Why the bot itself is slow

### 5.1 Every single click sleeps 100 ms inside xdotool (confirmed)

**Evidence.** `control.py:695-697`: `repeat = ["--repeat", "2", "--delay", "120"] if double else []`, then one `mousemove -- x y click <button>` subprocess (`:678-679`). No `--delay` on the single-click path, unlike scroll at `:736-737` (whose comment names the 100 ms pause) and type/key at `:708`, `:725`. Debian bookworm's xdotool 3.20160805.1 (`Dockerfile:33,45,63`) runs `usleep(delay)` after every click including the last, deliberately upstream. `handle_act` runs the batch synchronously under `input_lock` and answers after it (`:1127-1146`). The owner's clicks take the same branch (`computer-input.ts:66` emits no `double`); the bot's observe waits behind it (`computer-tools.ts:303-304`, `:326`).

**Magnitude** (inside `hush/computer:local`, medians):

| xdotool command | ms |
|---|---|
| `mousemove -- 100 100 click 1` | 105.8-117.8 |
| same with `click --delay 0 1` | 4.2-15.0 |
| `click --repeat 2 --delay 120 1` (double) | 249-258 |
| `click --repeat 2 --delay 0 1` | 16 |
| POST /v1/act one click over HTTP, loopback | 106-108 |
| POST /v1/act one move | 2-6 |

~100 ms per click, ~240 ms per double click, a wall-clock sleep, so identical on E2B. It is 85-90 % of `/v1/act`'s own time for a click, 12-15 % of the owner's click-to-visible, a few percent of a bot step.

### 5.2 One HTTPS request per action, a DB write per action, then a full observe (confirmed)

**Evidence.** `computer-tools.ts:296-304` loops `await computer.act([action])` one action at a time, by design so a takeover stops within an action (`:299` `shouldContinue`); `:322` awaits `session.onActions` per action, which `packages/core/src/executor.ts:627-631` turns into one `appendEvent` (a Postgres transaction) per non-wait action; `:325-326` observe by default (`:59-61`). `e2b-computer.ts:666-671` act is exactly one `controlRequest`. The server would run up to `MAX_ACTIONS = 50` in one request (`control.py:103`, `:1128`).

**Magnitude.** Per action: one API -> E2B request (~40-80 ms RTT, up to 3x without TLS reuse, unmeasured) + 2-30 ms xdotool spawn + 100 ms if a click + ~5 ms DB write. A 4-action batch with two clicks lands ~0.43-0.6 s before the observe starts with connection reuse, 0.75-1.2 s without. Batching into one request saves only the (n-1) extra round trips, ~0.12-0.25 s on a 4-action step; the click sleeps need 5.1, and a batched request needs an equivalent of the per-action takeover check or the owner's takeover waits for the whole batch (a consent property, not just latency).

### 5.3 Observe is LANCZOS + PNG level 6, 0.3-0.6 MB per step (confirmed)

**Evidence.** `control.py:867-875`: grab, `LANCZOS` resize when `maxWidth < screen width`, `image.save(buffer, format="PNG")` with Pillow's default compress level 6, base64. `computer-tools.ts:16` `OBSERVE_MAX_WIDTH = 1280`, `:229`. Forwarded untouched to the model as `image/png` (`:240-241`). `executor.ts:691` and `:702` require `image/png` for the share-to-chat path, and `app.ts:766-769` serves `/screen.png` from the same observe.

**Magnitude** (inside the image, Pillow 9.4, 1280x800 from a real Chromium page):

| Step | ms | Bytes |
|---|---|---|
| grab | 4.7-17.9 | |
| LANCZOS 1920 -> 1280 | 13.7-17.5 | |
| PNG default | 39.7-46.0 | 444-525 KB (592-607 KB base64) |
| PNG `compress_level=1` | 15.4-18.1 | within ±8 % |
| JPEG q90 4:4:4 | 2.9-3.5 | 242-360 KB (-24 to -45 %) |
| BILINEAR instead of LANCZOS | 6.8 | |
| WebP q90 | 54-70 | too slow |
| POST /v1/observe {maxWidth:1280} on loopback | 57-59 | 506 KB |

PNG is 53-68 % of observe CPU. ~47 ms avoidable per observe on the Mac (est. 100-150 ms on the sandbox, unverified 2-3x), ~2-10 % of a computer step. Shell and file steps never observe.

### 5.4 The model turn is the floor (confirmed by the project's own numbers, not re-measured)

A vision step is at least ~1-3 s and was ~17 s on MiMo V2.6 Pro per the gateway memory; the local checkout defaults to `deepseek/deepseek-v4.1-flash` (`apps/api/src/runtime.ts:32`) while origin/dev and the pilot run `mimo-v2.6-pro-ultraspeed`. Two 1280x800 PNGs per call (3.5 above) are ~2.4 MB of base64 upload per call, ~48 MB over a 20-step run, versus ~13.6 MB as JPEG. Every tool block already stores `durationMs` (`executor.ts:2011` `tool.completed`), so act versus observe versus model time per step on the pilot is readable from the messages table without new logging.

### 5.5 No settle wait between act and observe (confirmed gap, unmeasured)

`computer-tools.ts:326` observes immediately after the last action; `run_action` sleeps only for an explicit `wait` (`control.py:744`). A screenshot taken mid-render forces another observe plus a whole model turn, which costs more than every encoder saving above. No design in this study measured how often it happens.

### Ruled out for the bot loop

| Finding | Why |
|---|---|
| Screenshot context inflation | Trimmed to two per surface, `model-runtime.ts:22`, `:161-196`. |
| The challenge and takeover gates | `BRIDGE_SERVER.challenge` is a dict read per action (`control.py:1134`); `shouldContinue` is in-memory (`executor.ts:635-638`). |
| Viewer contention slowing observe | +0 ms at the real poll rate; see section 3 ruled-out list. |

## 6. Fix plan

Order: web-only wins today, one control.py bundle in one image rebuild, then the bot-loop lane, and a push relay only if 2-3 fps while scrolling still feels slow after the owner has lived with stage 2. Deploy API and web before the image at every stage: old sandboxes ignore the new header and the client keeps its backoff, so nothing breaks in either order of arrival.

### Stage 1: web only, hours, ships with the next app deploy

| # | Change | Files | Effort | Risk | Expected | Verify offline |
|---|---|---|---|---|---|---|
| 1a | Call `stream.refresh()` from an effect on `props.pointer?.seq` in `ComputerScreen` | `apps/web/src/ComputerPanel.tsx` near `:394`, stream at `:793` | 1 h | Low: `refreshCurrent` coalesces via `wakePending` (`computer-stream.ts:674`), never a second request in flight; the event is appended after `/v1/act` returned (`computer-tools.ts:303-322`), so the refresh sees the new pixels | Bot change visible ~80-150 ms sooner on a quiet screen; harmless after 2b | Add a case beside `computer-stream.test.tsx:822-844`: a `refresh()` during the 250 ms backoff cancels it |
| 1b | Draw frames 1:1 on a frame-sized canvas; patches at `patch.x/y/width/height` unscaled; expose `screen()` from the stream; pointer mapping uses it as `natural` | `computer-stream.ts:598-601` (guard), `:627-636`, `:473-477` (legacy); `ComputerPanel.tsx:832`, `:922`; `computer-input.ts:22-57` unchanged | 3-4 h | Low-medium: pointer mapping must switch in the same commit or clicks land at frame coordinates | +2.1 dB in the default pane, free; precondition for 2d | `computer-stream.test.tsx` expectations at `:514/:524` (canvas = frame size); `computer-input` unit tests; one owner click in the browser under `hush-dev` |
| 1c | Product call, not code: default share toward the owner's ~60 % preference, or default to Expand while a bot acts | `computer-share.ts:3` | minutes | None | Glyph size +35 % at the default split | `home.test.tsx` share assertions |

### Stage 2: one control.py bundle, one `pnpm computer:e2b-template` rebuild, days

New sandboxes only (`infra/e2b/README.md:11-21`); existing ones keep the old runtime until replaced. Run `python3 -m unittest infra/computer/test_control.py` and `infra/computer/smoke.sh` against `hush/computer:local` before rebuilding.

| # | Change | Files | Effort | Risk | Expected | Verify offline |
|---|---|---|---|---|---|---|
| 2a | Single click `["--delay", "0"]`; double `--repeat 2 --delay 60`; click budget 0.2 -> 0.05 s | `control.py:695-697`, `:222-235`; `smoke.sh` act step | 1 h | Low: one X connection keeps order; Chromium's double-click window is 500 ms; `--clearmodifiers` is not used on clicks so the trailing sleep bought nothing | -100 ms per click, -120 ms per double click, bot and owner | `test_control.py` act test asserts the fake xdotool argv; smoke: click round trip ~15 ms not ~115 |
| 2b | Long-poll `/v1/frame`: per-screen `threading.Condition` + wake counter; `frames.wake()` beside `broadcast.wake()` in `handle_act`'s finally and from the reset paths; `capture(after, width, wait)` returns 204 at once only at the deadline, otherwise waits with the lock released, adaptive tick 24 Hz for 1 s after a wake or change, 8 Hz to 10 s, then 4 Hz; before the resize, compare raw `tobytes()` with the newest revision's stored bytes and return 204 early. Wait rides in a request header `X-Hush-Frame-Wait` (0-10000) and is acknowledged with `X-Hush-Frame-Waited: 1`, because `frame_request` rejects unknown query keys and caps at 3 fields (`:659-663`), which is also how old images stay compatible. Deadline ≤10 s under `Handler.timeout = 30` | `control.py:1009-1110`, `:1143-1145`, `:513`, `:1400-1404`, `:1418-1431`; contracts `computer-frame.ts:9-12` (`wait`); `packages/core/src/computer.ts` ComputerFrame `waited?`; `computer-control-client.ts:529-590` (header, timeout = wait + 30 s); `app.ts:717-723`, `:740`, `:750` (pass `wait`, set the header); `computer-stream.ts:543-576` (send `wait=10000`; on a waited 204 reschedule at 0 and keep the delay at MIN) | 2 days | Medium: threading in a security-sensitive file. Never wait holding `self._lock`; Condition + counter avoids the Event-clear race with several viewers; +6.9 MB raw bytes per watched screen; one parked thread per viewer on `ThreadingHTTPServer` (`:1508`) which keeps the screen leased (`:80-87`, intended); keep `ownedScreen` before and `isSessionValid` after the hold since a request can now hold 10 s | Bot change -> visible mean ~0.25-0.4 s (vs 0.5-0.8), worst ~0.5 s (vs ~1.2); owner click ~0.35-0.55 s (vs 0.7-0.9); idle requests ~0.1/s (vs 1.5-2.5/s), DB reads ~0.5/s (vs ~10/s); idle sandbox CPU per viewer 2.5-8 % of a vCPU, about today's | `test_control.py` harness at `:270-285` already patches `grab_screen` and `threading.Timer`: add change-within-one-tick, `wake()` from another thread returns at once, deadline 204 with the base touched, a stale second viewer still gets a resized diff, lock not held while waiting. `computer-control-client.test.ts`: header forwarded, timeout widened. `computer-frame.test.ts`: `wait` bounds. `app.test.ts` frame suite: `wait` passes through, header set on 204 and 200. Give `fake-computer.ts` a `frame()` with wait semantics (it has only `stream` at `:181`), so `pnpm dev`, `app.test.ts` and `runtime-conformance.test.ts` exercise the long-poll instead of the 501 -> legacy path |
| 2c | `Image.Resampling.LANCZOS` at `:1071` and `:983`; `subsampling=0` with `quality=80` in `encode_frame_image` | `control.py:1071`, `:983`, `:994-997` | 1 h | Low: +22 % bytes per changed full frame (160 -> ~195 KB real page); with 2b's raw short-circuit the resize runs only on changed frames, so LANCZOS costs +7 ms Mac (~+15-20 ms sandbox) per changed frame, not per poll. HAMMING is the one-token fallback at BILINEAR cost (+1.2 dB) if bytes hurt | With 1b: ~25.8 -> ~31 dB in the default pane, text edges 75 % -> ~95 %, no chroma fringing on links | `test_control.py`: a full-frame payload reopens with `get_sampling() == 0` |
| 2d | 1920 tier for panes wider than 1440 device px only: `FRAME_WIDTHS` += 1920, `FRAME_CACHE_BYTES` 12 -> 28 MiB, contracts max 1920, client tier `pixels > 1440 ? 1920 : ...`. Keep 1920 at 4:2:0 to hold bytes | `control.py:124`, `:126`; `computer-frame.ts:4`, `:11`, `:18` and `computer-frame.test.ts` (1441 -> 1921); `computer-stream.ts:284-287` and the tier test | 2-3 h | Low-medium: full frames in the expanded view are 1.8x bytes, so scrolling there drops toward ~1.5-2 fps at 10 Mbps; +9 MB per cached revision per watched screen | +9 to +14 dB in the expanded view; per full frame CPU 13 -> 9 ms (no resize) | `test_control.py`: a 1920 request skips the resize and three 1920 revisions stay cached; `computer-stream.test.tsx:641-645` tier cases |
| 2e | `image.save(buffer, format="PNG", compress_level=1)` in `handle_observe` | `control.py:873` | 10 min | None: lossless, same format, `/screen.png` and the share path untouched | PNG 40-46 -> 15-18 ms in the image per observe (est. -50-90 ms sandbox), bytes within ±8 % | `test_control.py` observe test still decodes; `smoke.sh` observe step |
| 2f | Optional: `protocol_version = "HTTP/1.1"` with `self.close_connection = True` on the 401/404/400 exits that skip the POST body | `control.py:1353`, `:1473-1485` | 1 h | Low-medium: the half-read-body trap is the only hazard; measured win ≤1 ms per request | Lets the orchestrator-proxy hop reuse its connection; no visible latency change | smoke: an oversize POST followed by a GET on the same connection answers correctly |

### Stage 3: the bot-loop lane, days, can run in parallel with stage 2

| # | Change | Files | Effort | Risk | Expected | Verify offline |
|---|---|---|---|---|---|---|
| 3a | JPEG observe: `format: "jpeg"` (q85-90, `subsampling=0`) in `handle_observe` returning `imageBase64` + `mediaType` while keeping `pngBase64` for old APIs; contract and core types gain `mediaType`; `observeComputer` forwards it; share-to-chat and `/screen.png` keep requesting PNG | `control.py:860-881`; `computer-control-client.ts:109-118`; `packages/core/src/computer.ts` (`ComputerScreenshot`); `computer-tools.ts:229-244`; `executor.ts:691`, `:702` (accept both); `fake-computer.ts`, `daytona-computer.ts` | 1-2 days | Medium: cross-cutting contract change; vision accuracy at q85 not checked in this study, a misread costs a model turn | ~45 ms Mac (est. 100-150 ms sandbox) less per observe; body 0.6 -> ~0.33 MB through the E2B proxy; gateway upload per model call ~2.4 -> ~0.7 MB | `runtime-conformance.test.ts` observe shape for both media types; `computer-tools` unit tests; `app.test.ts` `/screen.png` stays PNG |
| 3b | Settle wait before observe: after an act, grab until two consecutive raw grabs match, capped ~300 ms | `control.py` `handle_observe` (a `settleMs` body field) or `computer-tools.ts:326` | half a day | Low | Fewer mid-render screenshots, each of which costs a whole extra model turn; unmeasured today, so instrument first (3d) | `test_control.py` with a `grab_screen` side effect that changes for N calls |
| 3c | One `/v1/act` per batch, only together with a per-action owner-takeover check the sandbox can see (holder state per action), and a split before any `type` over ~500 chars | `computer-tools.ts:296-323`; `control.py:1127-1142` | 1 day | Medium: consent. Today's per-action loop exists so a takeover stops within one action (`:296`); `handle_act`'s per-action check reads only the browser's human-check report (`:1133-1136`), not the owner's hold, which lives in the API (`executor.ts:635-638`) | -(n-1) x 45-85 ms per multi-action step, ~0.12-0.25 s on a 4-action step | `computer-tools` tests: `shouldContinue` before the request and before the observe; `test_control.py`: a batch stops at the first action after the holder changes |
| 3d | Read the real split: `durationMs` per tool block on the pilot (`executor.ts:2011`) before and after, and show act / observe / model time per step in the activity strip or a debug readout | `executor.ts`, `ComputerPanel.tsx` | half a day | None | The owner can tell pipeline time from model time | Existing executor tests for `tool.completed` |

### Stage 4: push relay, only if 2-3 fps while scrolling still feels slow, 2-3 days

Make `GET /computers/:botId/stream` (`app.ts:774-808`) the relay when `computer.frame` exists: authorize once, `watchSession` at the existing 15 s cadence (`:93`, `:786-790`), long-poll the sandbox back to back with 2b's `wait`, push each result to the browser as one `multipart/x-mixed-replace` part carrying `X-Hush-Frame` (the client already parses that framing, `computer-stream.ts:95-200`; the server already writes it, `control.py:977-991`), a zero-length keepalive on a deadline 204, a 2-3 frame / 600 KB ack window with a 5 s cap so a lost ack never wedges, and a `POST .../stream/ack` with a per-stream random ticket bound to the session hash, no DB. Expected from the owner's network: a bot change in ~0.2-0.35 s, 8-10 fps on typing-sized patches, 4-8 fps on scrolls at 10 Mbps, idle traffic 0, no 30 s freeze. Costs: the largest test rewrite in the repo (37 tests in `computer-stream.test.tsx`, the `app.test.ts` stream and frame suites), new concurrency in a security-sensitive route, an in-memory ticket map that assumes the single replica, and a saturated link during scrolls (~4.5 GB/h of full JPEG frames at 10 Mbps) unless a byte budget and tier downgrade ship first. The local-surface grant re-read (`app.ts:732-735`) must move into the `watchSession` callback or revoking the own-Mac grant stops ending the view. Keep `/frame` for one release.

### Stage 5: video, if ever

ffmpeg is already in the image (`Dockerfile:59`). x11grab -> libx264 veryfast zerolatency at native 1920x1200, Annex-B over one HTTPS response, API passthrough, WebCodecs `VideoDecoder` onto the same canvas, poller fallback. Measured in the image: 42-59 % of an Mac core at 15 fps (est. 0.9-1.8 of the 4 shared vCPUs while watched, ~0 idle with `mpdecimate`), 0.3-2.4 Mbit/s, 40.7-49.4 dB against 25.2 dB today, ~0.3 s glass-to-glass at a steady 15 fps. It is the only path to smooth scrolling from the owner's network and 5-8x fewer bytes than JPEG frames, but it makes the bot's own Chromium slower while the owner watches on a box with no GPU. Precondition before any code: `ffmpeg -benchmark -f x11grab ... -t 10 -f null -` through `/v1/shell` on a real sandbox. neko/WebRTC stays rejected for the pilot; record that against `docs/research/agent-computer-interface.md:119-126`.

### Not planned, with reasons

q90 (+31 % bytes, +0.3 dB). The 1920 tier in the default pane (1.8-2.5x bytes on every scroll frame). A smaller 204 backoff cap (burns more chains; the wake is the fix). WebP. An RFC 6455 server in `control.py`. Moving the API next to E2B on this evidence alone. `SCREEN_GEOMETRY` 1440x900 as a side effect of any of the above: it is a product decision about tablet breakpoints and it does not cut cost.

### Unverified leads, noticed by one reader and not checked

| Lead | What was claimed | Why it matters |
|---|---|---|
| picom on every screen (`control.py` `Screen._start`, `infra/computer/desktop/picom.conf`) | xrender compositing with shadows, 115 ms fades and rounded corners copies every Chromium repaint once more before XGetImage sees it | A few ms per repaint on a shared vCPU, plus fade frames on every menu; cosmetic on a headless screen |
| Chromium flags (`infra/computer/desktop/etc/chromium.d/90-hush`) | No `--disable-gpu`, no `--disable-smooth-scrolling`, no renderer limit | A screenshot taken mid-scroll animation costs the bot a wasted model turn; a GPU probe costs startup time |
| RAM per screen | ~550-800 MB per screen with one tab, so 8 GiB fits 9-12 live browsers, not `MAX_SCREENS = 20` | Swapless OOM, and CPU contention with 2-3 active bots plus a viewer |
| Egress TLS (`infra/computer/egress.py`) | A new TLS session per CONNECT, no resumption; through the owner's Mac each handshake crosses to the owner's network | Page loads several times slower for a bot routed through the Mac |
| DB work per tool call (`packages/core/src/executor.ts`) | ~15 queries and an advisory-lock connection held for the whole act + observe, from a small pool | ~50-100 ms per step; with many bots mid-observe in one pod the next call queues |
| Owner click-to-visible | RPC act chain, then a fresh frame chain: ~0.9-1.3 s warm | Section 3.2's 0.7-0.9 s is the lower bound; two readers disagree by ~0.3 s |

### Open holes this study did not close

Nothing was measured on a real E2B sandbox: every sandbox CPU figure is a 2-3x scaling. The E2B proxy's behaviour with a 10 s silent hold, a multi-minute stream, or the `X-Hush-Frame-Wait` header is unverified; streaming through it has never run in production. The owner's downlink is unmeasured, and it decides the 1920 tier's and the relay's byte budgets. Chromium + picom software compositing cost per screen (`control.py:95`) is unmeasured and may be the real CPU sink on the shared box. Owner input during a takeover stays one the owner's network RTT per batch (`ComputerPanel.tsx:885-893` awaits `send` before the next batch). Two viewers of one screen are untested under every design.

## 7. Measurements appendix

Environments: an Apple-silicon development Mac, Pillow 11.0.0 / Python 3.12 on the Mac; `hush/computer:local` (arm64, Debian bookworm, Pillow 9.4.0 / Python 3.11.2 / libjpeg-turbo 6.2, xdotool 3.20160805.1, ffmpeg 5.1.9) under Docker Desktop with `--cpus 4 --cap-drop ALL --shm-size 1g`, started as `smoke.sh` does. All scripts run with `python3 -I`.

**A. Pillow stage costs, synthetic 1920x1200 text/UI page** (`bench_capture.py 20`, medians, Mac | container, ms):

| Op | Mac | Container |
|---|---|---|
| frombytes BGRX unpack | 0.97 | 0.98 |
| convert('RGB') | 0.12 | 0.19 |
| resize 1920->1440 BILINEAR | 7.46 | 6.68 |
| resize 1920->1440 LANCZOS | 15.08 | 13.94 |
| resize 1920->1280 LANCZOS | 14.40 | 13.70 |
| resize 1920->960 BILINEAR | 5.26 | 4.85 |
| difference+getbbox 1440x900, identical | 3.72 | 2.24 |
| same, small typed change | 3.20 | 3.28 |
| same, scrolled page (bbox 0.44 of frame) | 3.11 | 3.53 |
| JPEG q80 default 4:2:0, 1440x900 | 2.07 / 237 KB | 2.14 / 269 KB |
| JPEG q80 subsampling=0 | 3.12 / 261 KB | 3.26 / 295 KB |
| JPEG q90 subsampling=0 | 3.30 / 349 KB | 3.47 / 396 KB |
| WebP q80 | 53.7 / 144 KB | 61.5 / 165 KB |
| WebP q80 method=0 | 19.0 / 172 KB | 23.1 / 198 KB |
| PNG 1440x900 default | 62.3 / 485 KB | 28.0 / 473 KB |
| PNG 1440x900 level 1 | 36.9 / 394 KB | 15.7 / 390 KB |
| PNG 1280x800 default (observe) | 65.7 / 485 KB | 39.7 / 525 KB |
| PNG 1280x800 level 1 | 33.8 / 415 KB | 15.4 / 455 KB |
| JPEG q90 4:4:4 1280x800 | 2.52 / 329 KB | 2.85 / 360 KB |
| WebP q90 1280x800 | 45.7 | 53.6 |
| base64 of the observe PNG | 0.40 | 0.37 |
| PNG full 1920x1200 | 87.5 / 358 KB | 38.0 / 354 KB |
| tobytes 1920x1200 | 1.90 | 0.81 |
| compare two 6.9 MB frames | 0.12 | 0.13 |
| JPEG q80 full 1920x1200 | 3.67 / 401 KB | 3.95 / 496 KB |
| Patch 228x26: JPEG / PNG | 0.02 / 2.7 KB, 0.39 / 4.6 KB | |

**B. Real Xvfb grab in the container** (`grab_timing.py`, Chromium showing a text page with a 4 Hz clock, 20 iters, medians): grab 4.67 ms (bare desktop 4.59); convert 0.17; resize 1440 BILINEAR 6.58; diff+getbbox 2.00; JPEG q80 1440 1.87 ms / 174 KB (bare 34 KB); full `capture()` path 16.44 ms (bare 15.90); observe path grab + LANCZOS 1280 + PNG 56.06 ms / 380 KB (bare 78.79 ms / 211 KB). Second run on a text-heavy Chromium capture: grab 17.9, LANCZOS 17.5, PNG 39.9 / 444 KB, base64 body 592 KB; PNG level 1 16.8 / 451 KB; JPEG q90 4:4:4 3.5 / 242 KB; JPEG q85 2.4 / 167 KB; WebP q90 63.7.

**C. HTTP on loopback to the container** (`time_frames.sh`, `curl -w`): 30 sequential `GET /v1/frame?maxWidth=1440`: first full JPEG 200 in 18.7 ms (174 KB); unchanged 204 in 13.5-17.5 ms; clock-tick patches 683-799 B PNG in 14.4-16.0 ms; after a scroll a full 205 KB JPEG in 22.1 ms. `POST /v1/observe {maxWidth:1280}`: 57.0-59.2 ms / 506 KB (bare desktop 76.6-78.0 ms / 281 KB); no maxWidth 57.5-59.9 ms / 551 KB. `GET /v1/challenge` x30: min 0.70, median 1.32, max 2.96 ms. `curl -v` shows `< HTTP/1.0 200 OK`, no Connection header, `* Closing connection`. In-container 204 polls on a new TCP connection each: median 16.3 ms (12.3-19.9, n=40); host -> Docker 15.0 ms (13.7-18.3, n=30).

**D. Actions** (`POST /v1/act` loopback and direct xdotool with `DISPLAY=:1`, `xdo_timing.py`, 5 runs, medians): act move 2.2-6.3 ms; act click 106.0-108.4; 5 moves 8.5-10.6; type "hello world" 26.9-30.8; scroll 3 11.8-14.2. Direct: `mousemove -- 700 650 click 1` 105.8-117.8; `click --delay 0 1` 4.2-15.0; `click --repeat 1 1` 115.0; `click --repeat 1 --delay 100 1` 115.3; `click --repeat 2 --delay 120 1` 249.2-257.8; `click --repeat 2 --delay 0 1` 16.0; `key --clearmodifiers --delay 1 ctrl+l` 9.3-11.3; `type --clearmodifiers --delay 1 -- hello world` 26.0-27.3.

**E. Contention** (`docker stats`, loopback pollers against the container, Chromium on an animating page, observe n=24): idle 23 % CPU (Xvfb 14 %, chromium 8 %, picom 1 %). Observe alone p50 50.0-51.1 / p90 51.0-53.3 ms. With one poller at ~30-33/s: p50 50.0-54.9 / p90 52.6-64.3; container at 51 % of one core, python3 +35 %, Xvfb +5 % (~12 ms CPU per poll, ~0.9-1.3 ms of it Xvfb). With one poller paced like the owner's network (~3/s): p50 50.9 / p90 52.7 (+0). Two unthrottled pollers of one screen: 27.7 ms per frame each vs 15.4 alone, aggregate 89/s vs 80/s. Only an unthrottled ~115/s poller moved observe by +4.8 ms and act from 3.0 to 6.0 ms.

**F. Chroma subsampling** (`subsampling_check.py`): a JPEG saved with `quality=80` and no `subsampling` reopens with `JpegImagePlugin.get_sampling() == 2` (4:2:0) on Pillow 11.0 and 9.4; `quality=95` still 4:2:0; `subsampling=0` gives 0 (4:4:4).

**G. Quality chain on a real 1920x1200 Chromium capture** (`quality_chain.py`, `verify_f7.py`, `verify_f7b.py`, `verify_f7c.py`; PSNR vs source LANCZOS-scaled once to the display width, display downscale modelled as bilinear):

| Display px | Chain | dB | Bytes |
|---|---|---|---|
| 1300 | current (BILINEAR 1440, q80 4:2:0, via 1920 canvas) | 25.81 (text crop 25.34) | 159,913 |
| 1300 | LANCZOS q80 4:2:0 via canvas | 27.52 | 176,500 |
| 1300 | LANCZOS q90 4:4:4 via canvas | 27.74 | 254,505 |
| 1300 | BILINEAR q80 canvas = frame | 27.90 | |
| 1300 | LANCZOS q80 4:2:0 canvas = frame | 30.84 | |
| 1300 | LANCZOS q90 4:4:4 canvas = frame | 31.36 | 254,505 |
| 1300 | LANCZOS 1440 lossless, canvas = frame | 31.54 | |
| 1300 | native 1920 q85 4:4:4 | 33.03 | 326,535 |
| 1300 | 1920 lossless canvas = frame | 33.25 | |
| 1050 / 1200 | delta current -> full bundle | +5.19 / +5.39 | |
| 650 (DPR 1) | current 960 tier / LANCZOS 960 q90 4:4:4 direct / native 1920 | 27.23 / 32.63 / 33.41 | |
| 2600 (expanded retina) | current / LANCZOS q90 4:4:4 canvas=frame / native 1920 q85 | 25.08 / 28.52 / 34.49 | |

Per-leg at 1300 px: canvas 1:1 +2.09 dB; BILINEAR -> LANCZOS +2.94; 4:2:0 -> 4:4:4 at q80 +0.20 (link crop +1.75; CbCr PSNR 35.7 -> 40.0); q80 -> q90 +0.32 (link crop +0.8; CbCr 42.7). Edge energy of the text crop vs reference: current 75 %, LANCZOS q80 4:2:0 1:1 95 %. Filter costs on the Mac: BICUBIC 29.90 dB at 10.8 ms, HAMMING 29.10 at 7.2, BOX 28.88 at 5.1, LANCZOS 30.84 at 14.5, BILINEAR 7.1.

**H. 1920 tier** (`f8_measure.py`, `f8_isolate.py`, synthetic 144-dpi page): 2560 px display: current 22.7 dB vs native 1920 q85 4:4:4 32.0; 2128/2560/2840 px: 26.1 vs 40.0 (bilinear ref) or 24.1 vs 34.8 (bicubic ref). 960 px DPR-1 pane: via canvas 22.5, 960 tier drawn direct 28.6, native 29.6. Default panes 1292/1400 px: current 24.1/23.9 vs native 31.1/31.3. CPU per full frame on the Mac: 1440 path 7.67 + 3.37 + 2.13 = 13.2 ms; 1920 path 5.28 + 3.69 = 9.0 ms at q80, 11.4 at q85 4:4:4. Bytes: 1440 q80 218 KB; 1920 q80 394 KB; 1920 q85 4:4:4 536 KB.

**I. Geometry** (`f9_measure.py`, synthetic, Pillow 11): 1920x1200 vs 1440x900 screen: frame JPEG q80 2.19 vs 2.17 ms, 289 vs 268 KiB; diff 3.2 vs 3.2; observe LANCZOS 14.3 vs 9.8 ms; observe PNG 74.2 vs 74.8 ms, 493 vs 511 KiB. Second run: frame 197 vs 219 KiB; observe PNG 61.5 vs 62.8 ms, 378 vs 420 KiB. Layout arithmetic from CSS constants: 1280 window -> frame ~425 CSS px (0.22); 1512 -> 526 (0.27); 1728 -> 622 (0.32); Air 1470 at DPR 2 -> 1022/1526/2352 device px at default/max/expanded; Pro 1512 -> 1059/1606/2436.

**J. Viewer pipeline experiment** (`viewer/pipeline_experiment.py`, synthetic desktop, PSNR / Laplacian variance / chroma MAE): 1022 px: CUR 30.46/576/0.353; ONCE 32.46/854; C1440 (LANCZOS q85 4:4:4) 35.53/1217/0.258; F1920 36.10/1319/0.244; BOT 1280 PNG 35.09. 1526 px: CUR 28.72/278; C1440 33.15/812; F1920 36.82/998. 2352 px: CUR 28.28/86; C1440 31.33/242; F1920 37.81/442. Bytes: CUR 96,316; C1440 133,669; F1920 q85 4:4:4 201,274; F1920 q80 4:2:0 154,066; BOT PNG 137,916 (base64 183,888).

**K. Observe payload scaling** (`measure_png.py`, synthetic page with a noise photo): 1280x800 PNG 912 KB (98 ms) / base64 1216 KB; PNG level 1 727 KB (46 ms); JPEG80 255 KB (4 ms); JPEG85 288 KB; WebP80 195 KB (71 ms). 1024x640 PNG 682 KB (64 ms), JPEG80 191 KB. 960x600 PNG 554 KB. 800x500 PNG 435 KB. 1920x1200 PNG 1362 KB (143 ms). Derived: two screenshots per model call ≈ 2.4 MB PNG-base64 vs 0.68 MB JPEG-base64; 20-step run ≈ 48 MB vs 13.6 MB uploaded.

**L. Network from a client on the owner's network** (`curl -s -o /dev/null -w` with namelookup/connect/appconnect/starttransfer; ping): `app.hushbot.dev` does not resolve. `https://app.oaksignal.io/healthz`: series 1, five fresh connections TTFB 311/604/284/829/584 ms, reused 368/379; series 2 reused 426/500/499/381 (first 815 with connect 105, TLS 252); series 3 (h2) cold 299 ms (connect 26, TLS 67), reused 215/276/253/247/252. ping Cloudflare edge 23.8-28 ms; 1.1.1.1 22.7-36.6; Google `generate_204` TTFB 211-250. `api.e2b.dev` TTFB 507-530 (cold 1196), a Google front end, ping 31-66. `e2b.app` reused TTFB 111-112 (LB redirect). `49983-xxxxxxxx.e2b.app` TTFB 655-1194 (502 from a routed backend), TLS done 245-255 ms from the owner's network, `via: 1.1 google`, HTTP/2, `alt-svc: h3`. traceroute e2b.app reaches a Google front end at hop 6, 29.7 ms. 

**M. Database** (`measure-frame-queries.mts`, repo schema migrated into a throwaway postgres:16 on loopback, exact five-query sequence through `createDb`): p50 1.76 ms, p95 2.61 ms; single `session.findUnique` p50 0.33 ms; raw pg for the same five 1.41 ms; two concurrent pollers plus a writer p50 1.68 ms.

**N. HTTP/1.0 vs 1.1** (`http10_bench.py`, `http10_vs_11.py`, ThreadingHTTPServer on loopback, 380 timed requests): HTTP/1.0 small body median 0.19 ms vs HTTP/1.1 keep-alive 0.10; 120 KB body 0.23 vs 0.11. `python3 -c "import http.server as h; print(h.BaseHTTPRequestHandler.protocol_version)"` -> HTTP/1.0. Node 24.18.0 bundles undici 7.28; `lib/dispatcher/client.js:252` default `keepAliveTimeout` 4 s.

**O. Poll simulations** (`poll_sim.py`, `backoff_sim.py`): cycle 300/350/400 ms, 250 ms backoff, capture mid-cycle, change at a uniform phase: change -> visible mean 425/475/525 ms, min 150/175/200, p90 644/715/784, max 700/775/850. Backoff cost vs wake-on-action: mean 140-149 ms, p50 160-207, max 250; recoverable from the owner's network by a client-side wake ~83-97 ms mean (event arrives ~150-170 ms after the pixels change), ~114 ms for a US viewer.

**P. Video encoder in the container** (`ffmpeg -benchmark -f x11grab ... -t 10 -f null -` and `-f h264`, `video_bench2.txt`, arm64 Mac under `--cpus 4`): x11grab alone 1920x1200/15 fps 1.4 % of a core; x264 ultrafast/veryfast zerolatency 15 fps 34 % static, 42-50 % scrolling terminal, 45 % auto-scrolling Chromium, 53-59 % with 4:4:4; 30 fps 75 %; 2560x1600/15 fps 79 %; VP9 realtime cpu-used 8 31 % at ~6x the bits. ffmpeg RSS 87 MB. Bitrate at 15 fps: static 16-50 kbit/s plus a 120-240 KB keyframe per GOP; scrolling terminal 0.33-1.1 Mbit/s; Chromium scrolling 40 px per 66 ms 1.9-2.4 Mbit/s. PSNR of the decoded keyframe vs the real capture: crf23 4:2:0 40.7 dB, crf18 4:2:0 41.3, crf23 4:4:4 46.5, crf18 4:4:4 49.4, veryfast crf20 4:4:4 44.5; current chain measured the same way 25.2. 1440x900 at 1.0x with ffmpeg scaling 4.34 vs 4.24 s per 10 s.

**Q. Code facts checked in this study** (`awk`/`grep` over the working tree): `computer-stream.test.tsx` has 37 tests, the backoff assertion at `:822`; `test_control.py` has 85 tests, the `ScreenFrames` harness patches `grab_screen` at `:283`; `fake-computer.ts` and `fake-host-computer.ts` implement `stream` and `act` but no `frame` (`:181`, `:190`; `:116`, `:124`), `daytona-computer.ts:949` passes `frame` through; `runtime-conformance.test.ts` has no frame case; `computer-image.ts:5-6` pins `hush-computer:v0.0.8`; `10-api.yaml:32` one replica, `:121-126` 500m CPU / 2 Gi; `20-gateway.yaml:96` backend timeout 3600 s; `client.ts:6` pg pool max 4; `app.ts:93` session re-check 15 s; `runtime.ts:32` local default model `deepseek/deepseek-v4.1-flash`.

The benchmark scripts named in the appendix lived in the study session's scratchpad and are not in the repository; the tables above carry their results.
