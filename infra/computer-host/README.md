# infra/computer-host — the owner's own machine ("your computer")

This directory is reserved for **Phase 2**: the real macOS control daemon that
lets a bot drive the owner's own Mac over hush's existing control-client
protocol. Phase 1 (the whole additive "local" surface — consent grant, the
Computers list, the pane tab, Take over / Return control, attended-only
enforcement) ships against an in-memory **fake** driver
(`packages/adapters/src/fake-host-computer.ts`, `HUSH_COMPUTER_HOST=fake`), so
the daemon here is the only piece still to build.

## What it is

A small, **signed, loopback-only** macOS helper that mirrors
`infra/computer/control.py` (the in-VM input daemon the sandbox backends speak
to) for the endpoints the local surface uses — and nothing more:

| Endpoint | Request → response | Notes |
|---|---|---|
| `GET /healthz` | → `{ ok }` | Unauthenticated; also checks TCC grants. |
| `POST /v1/observe` | `{ maxWidth?, format?: "png" \| "jpeg", settleMs? }` → `{ pngBase64 \| jpegBase64, mediaType, width, height, screen:{width,height} }` | **Full-display** capture; `screen` is the display's **logical** size. The bot asks for `format: "jpeg"` and, after input, `settleMs` (wait up to that long for two equal reads); a daemon that ignores both and answers `pngBase64` still works. |
| `POST /v1/act` | `{ actions:[…] }` → `{ ok }` | **Absolute** display-coordinate mouse/keyboard, serialized under a lock. |
| `GET /v1/stream` | → `multipart/x-mixed-replace; boundary=hushframe` | ~12fps JPEG. |

**No `/v1/shell`, no `/v1/fs`** — GUI only. A personal machine's files and shell
are out of scope; the agent's shell/file tools stay bound to the bot's own
screen on its owner's shared cloud machine
(`packages/core/src/computer-tools.ts` keeps `target` to observe/act).

**One machine, one screen.** The Mac is a single machine for the whole account
with a single display, so every bot drives the same screen. Unlike
`control.py`, the daemon has no named screens: hush never sends a `"screen"`
field or a `?screen=` query to it, and a request that names one gets a 400.

The hush side is already done: `createHostComputerProvider({ baseUrl, token })`
(to be added to `packages/adapters`) wraps this daemon with the existing
`createComputerControlClient` over loopback + a bearer token, wired by
`HUSH_COMPUTER_HOST=macos` + `HUSH_COMPUTER_HOST_URL`/`_TOKEN`
(`apps/api/src/runtime.ts:resolveHostProvider`). It must pass the host variant
of the shared conformance suite (`describeComputerConformance(..., { lifecycle: "host" })`).

## How to build it (adapted from the MIT `open-codex-computer-use`)

The reference repo (https://github.com/iFurySt/open-codex-computer-use, MIT,
zero network/telemetry) is **app/window-scoped**; we reuse its macOS primitives
but target the **whole display** with **absolute** coordinates:

- **Capture** — `ScreenCaptureKit`: `SCShareableContent.current.displays` →
  `SCContentFilter(display:excludingWindows:)` → `SCScreenshotManager.captureImage`.
  Report the `SCDisplay`'s logical `width/height` as `screen` (so the agent's
  0–4096 coordinates map 1:1 to CGEvent display points), the downscaled PNG's
  size as `width/height`. (Reference: `AccessibilitySnapshot.swift` — reuse
  `BlockingAsyncBridge`, `boundedScreenshotPNGData`, `pngData`; swap the
  window filter for a display filter.)
- **Input** — CoreGraphics `CGEvent` posted to the **global** `.cghidEventTap`
  (not the per-pid path): `clickGlobally` / `scrollGlobally` / Unicode
  `typeText` / keycode `pressKey`. CGEvent display points are top-left origin,
  so an agent `(x,y)` → `CGPoint(x,y)` with no transform. Translate hush's
  xdotool-style key syntax ("Return", "ctrl+l", "Page_Up") to `CGKeyCode` via
  an extended `KeyMapping.swift` table. (Reference: `InputSimulation.swift`,
  `KeyMapping.swift`.)
- **Permissions** — report `AXIsProcessTrusted()` + `CGPreflightScreenCaptureAccess()`;
  prompt with `AXIsProcessTrustedWithOptions({AXTrustedCheckOptionPrompt:true})`
  and `CGRequestScreenCaptureAccess()`; deep-link the `x-apple.systempreferences:`
  panes if still missing. (Reference: `Permissions.swift`.)
- **HTTP server** — the reference repo has none (stdio JSON-RPC only). Use
  `Network.framework` `NWListener` bound to loopback (zero third-party deps, per
  hush's no-telemetry / minimal-deps rule) with a hand-rolled HTTP/1.1 parser
  and the multipart stream framing above. Bearer auth via constant-time compare,
  token from the environment; `/healthz` unauthenticated.
- **Signing / TCC** — macOS keys Accessibility + Screen-Recording grants to the
  binary's code-signing identity + path, so ship a `.app` with a fixed
  `CFBundleIdentifier` and `LSUIElement`, installed at a stable path. Ad-hoc
  `codesign -s -` is adequate on one dev Mac (re-approve after an in-place
  rebuild changes the cdhash); a Developer ID identity with `--options runtime`
  survives rebuilds.

Suggested SwiftPM layout (swift-tools 6.2, `.macOS(.v14)`): a `HushControlKit`
library (DisplayCapture, InputGlobal, KeyMapping, Permissions) + a
`hush-control-daemon` executable (NWListener + the four routes + bearer auth),
plus a build/sign script.

## Safety invariants this daemon must keep

- **Loopback only** + bearer token; never bind a routable interface.
- **GUI only**: never implement shell or filesystem endpoints.
- **No network / no telemetry** of its own (the reference repo already has none).
- Nothing is logged: no screenshots, no coordinates, no request bodies.
- It does **not** gate consent — that is hush's grant + the OS TCC prompts. The
  daemon simply refuses when a TCC permission is missing.
