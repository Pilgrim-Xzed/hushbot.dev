# infra/computer — the bot computer image

The Debian image every bot computer runs: headless X desktops (a default screen, plus a
screen per bot on the machine an owner's bots share) behind a token-auth control server,
as uid 1000 with no privilege escalation. "Bot computers" in the root README says what it
is for; `infra/e2b/README.md` and `infra/daytona/README.md` say how to serve it.

| File | Role |
| --- | --- |
| `Dockerfile` | Two stages: a builder renders the wallpaper and dock icons; the runtime image carries the desktop, Chromium and the tools below. |
| `start.sh` | Boots the display, the window manager and `control.py` under tini. |
| `control.py` | The control server: screens, observe and act, shell, files, the stream, egress login. |
| `browser.py`, `cookies.py`, `cookie-host.py` | Chromium per screen, and the hush extension's native host that carries sign-ins between screens. |
| `egress.py` | The browser egress client: on from boot with `HUSH_EGRESS=1`, otherwise after the API's login. |
| `desktop/` | Wallpaper, icons, dock, GTK, fontconfig, Chromium policy and the extension. |
| `smoke.sh`, `test_*.py` | Host-side smoke test and unit tests; `.dockerignore` keeps them out of the image. |

## Image version

The next image also carries the hands-off gate: an unattended `/v1/act` is refused on social,
mail and ads sites (`HANDS_OFF_HOSTS` in control.py), and an unattended `/v1/shell` gets no
display. A scheduled run on an older machine may look but not act.

**v0.0.7, published 2026-10-13.** It adds `git`, `ffmpeg`, `jq` and `python3-bs4` for the CMO
bot's channel skills (site fixes as pull requests, video crops and captions, JSON in the shell,
parsing the pages it fetches) and carries the hands-off gate above. The default image is
`docker.io/xzed/hush-computer:v0.0.7@sha256:1f924ff0…`, pinned in
`packages/adapters/scripts/build-e2b-template.ts` and `build-daytona-snapshot.ts` and quoted
in `infra/e2b/README.md` and `infra/daytona/README.md`; the pilot's E2B template
`hush-computer` was rebuilt from it the same day. Machines created before keep their older
build until recreated: they lack the four tools, and a scheduled run on them may look but
not act.

Publishing is a deliberate step, never part of a merge:

```sh
pnpm computer:publish docker.io/<namespace>/hush-computer:v0.0.8
```

It builds for `linux/amd64`, pushes, and prints the digest-pinned reference. Put that
reference in the four places above, then rebuild the E2B template or Daytona snapshot
(`pnpm computer:e2b-template`, `pnpm computer:daytona-snapshot`). Machines created
afterwards get the new image; existing ones keep theirs.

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
