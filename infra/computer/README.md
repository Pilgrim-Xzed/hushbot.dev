# infra/computer — the bot computer image

The Debian image every bot computer runs: headless X desktops (a default screen, plus a
screen per bot on the machine an owner's bots share) behind a token-auth control server,
as uid 1000 with no privilege escalation. "Bot computers" in the root README says what it
is for; `infra/e2b/README.md` and `infra/daytona/README.md` say how to serve it.

| File | Role |
| --- | --- |
| `Dockerfile` | Two stages: a builder renders the wallpaper and dock icons; the runtime image carries the desktop, Chromium and the tools below. |
| `start.sh` | Boots the display, the window manager and `control.py` under tini. |
| `control.py` | The control server: screens, observe and act, shell, files, the stream, egress login, restart and sign-out. |
| `browser.py`, `cookies.py`, `cookie-host.py` | Chromium per screen, and the hush extension's native host that carries sign-ins between screens. |
| `egress.py` | The browser egress client: on from boot with `HUSH_EGRESS=1`, otherwise after the API's login. |
| `desktop/` | Wallpaper, icons, dock, GTK, fontconfig, Chromium policy, the extension and `bin/hush-card`. |
| `smoke.sh`, `test_*.py` | Host-side smoke test and unit tests; `.dockerignore` keeps them out of the image. |

## Image version

This checkout makes the live view quicker and sharper and the bot's own look cheaper.
`GET /v1/frame` holds for up to `X-Hush-Frame-Wait` ms (10 s at most) until the screen
differs from `after`, answering 204 only at the deadline, and marks an honoured hold with
`X-Hush-Frame-Waited: 1`; input on the screen ends a hold at once, and an unchanged screen
is told from a raw grab that every viewer's revision of the same pixels shares, before any
resize. Four requests may hold per screen; a fifth answers at once, unmarked. A hold ends
early once its client has closed the connection. Frames are LANCZOS-scaled JPEGs at quality 80
with full chroma, in a 1920 tier as well as 640, 960 and 1440. A single click no longer
sleeps 100 ms inside xdotool; a double click's two clicks are 60 ms apart. `POST /v1/observe`
takes `format: "jpeg"` (quality 90, full chroma, returned as `jpegBase64`) and `settleMs`
(the grab waits until two reads agree, 1 s at most); PNG stays the default, at the fastest
compression level, and every answer names its `mediaType`. An API from before sends no
hold header and no format, and sees the image behave as before.

This checkout also lets bots operate every site on their computer, including signed-in
X, LinkedIn, Reddit, mail and other accounts. It no longer blocks clicks, typing or keys
by site or run mode. Shell commands retain their screen environment in attended and
unattended runs. The `unattended` request flag remains accepted and validated for wire
compatibility; observations no longer advertise the removed `handsOff` capability.

Human-verification checks still return 409 `challenge` for bot input, including input in
an unattended run. The owner's takeover, `holder:"owner"`, can complete the check.
Authentication, action validation, input serialization and timeouts are unchanged.
Chromium profile directories remain closed to the file routes. That file guard is not a
boundary against the model: the shell shares uid 1000 with the displays, bridge socket
and profiles.

The lifecycle routes behind Settings → Bots' computer remain: `POST /v1/restart` takes
every screen's desktop down and brings the default one back; a named screen returns on
its next request. `POST /v1/signout` quits every browser, removes every Chromium profile
and empties the cookie bridge; neither route touches the home's files. A bot's shell
shares uid 1000 and can reach these operations with the control token, as it could already
do by hand. Reset computer destroys the machine provider-side and is not an in-VM route.

**The published v0.0.8 image still has the old site restrictions**, and it has neither
`POST /v1/page`, the `open` action below, `hush-card`, the frame hold, the JPEG observe nor
the click without its sleep: v0.0.9 will carry them. It is pinned in
`packages/adapters/scripts/computer-image.ts` as `COMPUTER_IMAGE`, which both template
builders read. Updating this checkout or the API does not update an existing computer.
An existing or paused sandbox keeps its runtime, browser sign-ins and files.

Roll out full browser access with the matching API/core release:

1. Deploy the API/core that no longer requires the removed `handsOff` capability. Older
   APIs refuse unattended actions when that capability is absent.
2. Rebuild the E2B template with `pnpm computer:e2b-template`. Its install overlay copies
   this checkout's control files and desktop onto the published base image; only newly
   created sandboxes receive those changes.
3. Publish a new image tag, update its digest pin in `computer-image.ts`, and rebuild the
   E2B template and any Daytona snapshot used by the deployment. Daytona snapshots use
   the published image directly. Never replace an existing published tag.
4. Existing computers need a separately planned runtime update or replacement. Do not
   reset one to apply this change without accounting for the owner's files and sign-ins.

Publishing is a deliberate step, never part of a merge:

```sh
pnpm computer:publish docker.io/<namespace>/hush-computer:v0.0.9
```

The command builds for `linux/amd64`, pushes, and prints the digest-pinned reference.
Use that reference for `COMPUTER_IMAGE` before running `pnpm computer:e2b-template` or
`pnpm computer:daytona-snapshot`. This source change does not itself publish an image or
update a live machine.

## Routes

Every route but `GET /healthz` takes the bearer token. `screen` in a body (or `?screen=`
on the GETs) names a bot's screen; no screen is the default one.

| Route | Does |
| --- | --- |
| `POST /v1/shell` | Runs a command in the home with the screen's display. |
| `POST /v1/observe` | A PNG of the screen, with the browser's `challenge` report. |
| `POST /v1/act` | A batch of input actions: `click`, `move`, `type`, `key`, `scroll`, `wait`, `open`. |
| `POST /v1/page` | The page on the screen as text, after loading an address when given. |
| `POST /v1/fs/read`, `/v1/fs/write`, `/v1/fs/list` | The machine's home, except browser profiles. |
| `POST /v1/egress`, `/v1/egress/routes` | The browser egress login and per-screen routes. |
| `POST /v1/restart`, `/v1/signout` | Every desktop down and back; every browser signed out. |
| `GET /v1/stream`, `/v1/frame`, `/v1/challenge` | Live frames, one frame, the human-check report alone. |

### Reading a page as text

The bot's text channel goes through the hush extension over the same native-messaging
bridge that carries sign-ins (`browser.py`), not through DevTools, which would mark the
browser as automated. A scheduled run reads a thread or a channel in one call instead of
several screenshots.

`POST /v1/page` with `{"screen"?, "url"?, "newTab"?, "offset"?, "limit"?, "links"?}`
answers `{"page": {...} | null, "challenge": ...}`. `page` is the active tab's
`{"url", "title", "total", "text", "links"?}`: `text` is the body's visible text (blank
runs folded, trimmed) from `offset` (default 0) for at most `limit` characters (1 to 20000,
default 12000), `total` its whole length, and `links`, only when asked, the first 120 web
links with visible text as `{"text", "href"}`. `null` means no web page is on screen (a new
tab, a browser page, or a page from before the extension loaded). When `url` is given it is
loaded first: in the tab on screen, or in a new tab when `newTab` is true, when the tab on
screen is a human check, or when no web page is on screen; the call answers once the page
is complete or 8 seconds have passed. Addresses are `http(s)`, at most 2048 characters,
with no whitespace or control characters.

The `open` action of `/v1/act`, `{"type": "open", "url": ..., "newTab"?: bool}`, loads an
address the same way inside an input batch. Loading is input: it waits while the screen's
browser reports a human check (409 `challenge`, `performed` as for any action), and it runs
under the screen's input lock. Reading is not: a read under a check still answers, with the
report beside it. A screen with no browser yet gets one started at the address, as the dock
would (`chromium <url>` with the screen's display and profile), and `/v1/page` waits up to
10 seconds for it to join the bridge; a screen whose browser never answers gets 503
`{"error": "no browser"}`. Page text and addresses pass through to the caller only: never
a log, an error message or any store.

## What is in it

- Desktop: Xvfb, Openbox, picom, tint2, feh, pcmanfm and xterm; xdotool for input (at /opt/hush/libexec, off every PATH, driven only by control.py); the
  fonts an ordinary Debian desktop has.
- Chromium with the hush extension and a managed policy that keeps an owner's sign-in from
  persisting a recoverable password or card into the bot-readable home.
- Tools bots use from the shell: python3 with Pillow and BeautifulSoup, curl, git, jq and
  ffmpeg.
- `hush-card`, from v0.0.9 (the published v0.0.8 image has none): a text card PNG for an
  original post. `hush-card --text "..." --out ~/cards/one.png [--brand "..."]
  [--size 1080x1350|1080x1080] [--palette 1|2|3|4]` draws the words in Inter on a solid
  background at the largest size that fits, the brand small at the bottom, and prints the
  path. Text is at most 240 characters, the output a `.png` inside the home; emoji may
  render as boxes.
- Nothing per-user: the home is a bind mount, so settings live under `/etc`.

## Build and test locally

```sh
pnpm computer:build                                  # hush/computer:local
(cd infra/computer && python3 -m unittest)           # unit tests; need Pillow on the host
infra/computer/smoke.sh                              # builds, boots a disposable container, exercises every endpoint
```
