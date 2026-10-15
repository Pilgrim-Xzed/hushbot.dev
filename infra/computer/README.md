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
| `desktop/` | Wallpaper, icons, dock, GTK, fontconfig, Chromium policy and the extension. |
| `smoke.sh`, `test_*.py` | Host-side smoke test and unit tests; `.dockerignore` keeps them out of the image. |

## Image version

This checkout lets bots operate every site on their computer, including signed-in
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

**The published v0.0.8 image still has the old site restrictions.** It is pinned in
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

## What is in it

- Desktop: Xvfb, Openbox, picom, tint2, feh, pcmanfm and xterm; xdotool for input (at /opt/hush/libexec, off every PATH, driven only by control.py); the
  fonts an ordinary Debian desktop has.
- Chromium with the hush extension and a managed policy that keeps an owner's sign-in from
  persisting a recoverable password or card into the bot-readable home.
- Tools bots use from the shell: python3 with Pillow and BeautifulSoup, curl, git, jq and
  ffmpeg.
- Nothing per-user: the home is a bind mount, so settings live under `/etc`.

## Build and test locally

```sh
pnpm computer:build                                  # hush/computer:local
(cd infra/computer && python3 -m unittest)           # unit tests; need Pillow on the host
infra/computer/smoke.sh                              # builds, boots a disposable container, exercises every endpoint
```
