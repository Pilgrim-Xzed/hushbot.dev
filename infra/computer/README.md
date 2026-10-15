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

This checkout carries the hands-off gate: an unattended `/v1/act` is refused on social, mail,
ads, publishing, CRM and chat sites (`HANDS_OFF_HOSTS` in control.py, 38 hosts mirrored in
`packages/core/src/computer-tools.ts`), and refused with 409 `challenge` while the screen's
browser reports a human check (the owner's takeover, `holder:"owner"`, passes); the Chromium
profile directories are closed to the file routes; an unattended `/v1/shell` gets no display.
On X, LinkedIn and Reddit (`OWNER_ONLY_HOSTS`) a bot's clicks and typing are refused in every
run; the owner's takeover is the only hand that posts there. The site is read from the focused
window's active tab, so the gate holds while that window has focus.
It is a guard against a run's mistakes, not a boundary against the model: the shell shares
uid 1000 with the displays, the bridge socket and the profiles.

It also carries the lifecycle routes behind Settings → Bots’ computer: `POST /v1/restart`
takes every screen's desktop down and brings the default one back (a named screen returns on
its next request), and `POST /v1/signout` quits every browser, removes every Chromium profile
and empties the cookie bridge; neither touches the home's files. Like the gate, these routes
guard against a run's mistakes, not against the model: a bot's shell shares uid 1000, can
read the control token and could reach either route on loopback, as it could already do the
same by hand (`pkill chromium`, `rm -rf ~/.config/chromium*`, `pkill Xvfb`). They add
orderliness, not capability, and that stands until bot shells run under a second uid. Reset
computer, the only destructive action, is provider-side (the machine is destroyed and created
afresh) and unreachable from inside.

Which machines have it:

- E2B: the template overlays this checkout's control files and `desktop/` on the published
  image and reruns `install.sh`, the image's own last step, so sandboxes created after
  `pnpm computer:e2b-template` is rerun carry the gate. Existing and paused sandboxes keep
  the runtime they were created with.
- Daytona: a snapshot is the published image as is, so it carries the gate only from
  v0.0.7.

**On a machine without the gate, an unattended run (scheduled or Auto approve) looks and
uses the shell but performs no computer action**: observe never says `handsOff`, and the app
refuses to act without it.

**v0.0.8 is the published image** (`docker.io/xzed/hush-computer:v0.0.8@sha256:f7c9f369…`,
pinned once in `packages/adapters/scripts/computer-image.ts` as `COMPUTER_IMAGE`, which both
`build-e2b-template.ts` and `build-daytona-snapshot.ts` read). Published 2026-10-14 from the
same Dockerfile and package set as v0.0.7 (the 471 Debian packages, Chromium included, are
the same versions; only `control.py` and `browser.py` changed): it adds the `OWNER_ONLY_HOSTS`
gate in every run, the `/v1/restart` and `/v1/signout` routes behind Settings → Bots' computer,
and the cookie bridge's clear. v0.0.7 (2026-10-13, digest `1f924ff0…`: `git`, `ffmpeg`, `jq`,
`python3-bs4` for the CMO bot's channel skills and the hands-off gate; republished 2026-10-14,
digest `e8bb5bdd…`: plus `install.sh`, the 409 challenge, the profile denial and thirteen more
gated hosts) stays published; v0.0.6 lacks the four tools and the gate. A machine keeps the
build it was created with until it is recreated.

Publishing is a deliberate step, never part of a merge:

```sh
pnpm computer:publish docker.io/<namespace>/hush-computer:v0.0.8
```

It builds for `linux/amd64`, pushes, and prints the digest-pinned reference. Put that
reference in `computer-image.ts`, then rebuild the E2B template or Daytona snapshot
(`pnpm computer:e2b-template`, `pnpm computer:daytona-snapshot`). Machines created
afterwards get the new image; existing ones keep theirs.

Rollout of the gate, in order:

1. Merge.
2. Rerun `pnpm computer:e2b-template`: sandboxes created afterwards carry the gate; existing
   and paused ones keep the old runtime, and an unattended run on them looks but does not
   act until they are recreated.
3. Same release: publish the image, move `COMPUTER_IMAGE`, and rerun
   `pnpm computer:e2b-template` (v0.0.7 and v0.0.8 both done 2026-10-14). Daytona is not
   in use; its snapshot would need `pnpm computer:daytona-snapshot` the same way.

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
