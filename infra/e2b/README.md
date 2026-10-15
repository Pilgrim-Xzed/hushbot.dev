# Bot computers on E2B

Operator runbook for serving bots' computers from [E2B](https://e2b.dev) sandboxes. They
start fast and resume where they left off, but E2B can read everything in them. Computers
are optional: leave `HUSH_COMPUTER_CLOUD` unset (or `none`) and no bot has one.

## One-time setup

1. **Account and key.** Create an E2B team and copy its API key from the dashboard. It
   belongs in the hush API environment only; never commit it.
2. **Build the template.** E2B cannot build the multi-stage `infra/computer/Dockerfile`, so
   the template starts from the published desktop image. With `E2B_API_KEY` set in the
   environment, run this from the hush repo root:

   ```sh
   pnpm computer:e2b-template [<image>] [<template>]
   ```

   The default template is `hush-computer`, and the default image is pinned by digest as
   `COMPUTER_IMAGE` in `packages/adapters/scripts/computer-image.ts` (the one pin both
   cloud templates share; "Image version" in `infra/computer/README.md` says when it moves).
   Pass your own image by digest too. It must be `linux/amd64` (`pnpm computer:publish`
   builds that). The template runs as user `hush` in `/home/hush` with 4 CPUs and 8 GiB
   (the most a Hobby team can give a template), room for several bots' screens and browsers.
   It has no start command: hush boots each sandbox's desktop itself, with that machine's own
   control token. Rerunning the script rebuilds the template; sandboxes created afterwards
   get the new one. The script overlays the checkout's public control files and `desktop/`
   tree (Chromium policy, native-host manifest and the hush extension) onto that image and
   reruns the image's own install step (`infra/computer/install.sh`), so the template carries
   the checkout's browser-control behavior before the next image is published. Existing sandboxes,
   including paused ones, retain their runtime until an operator updates it; rebuilding a
   template does not replace their files or memory. The script prints only the template's id
   and name.
3. **Point hush at it.** In the API environment set `HUSH_COMPUTER_CLOUD=e2b` plus
   `E2B_API_KEY` and `E2B_CONTROL_SECRET` (generate it with `openssl rand -hex 32`; each
   machine's control token is derived from it). `E2B_TEMPLATE` defaults to `hush-computer`.
   `E2B_DOMAIN` is optional and only needed for a non-default E2B domain. Set
   `HUSH_COMPUTER_TIMEZONE` to the region's zone (`America/Los_Angeles` for the default
   `us-west1`) so the browser's clock matches the address sites see; empty keeps UTC.

## Static browser egress

Optional. With `HUSH_EGRESS_ADDRESS`, `HUSH_EGRESS_FINGERPRINT`, and `HUSH_EGRESS_SECRET` set
(see "Egress" in `infra/gcp/README.md`), every bot's browser reaches the internet through
hush's egress proxy from one static address instead of E2B's shared, rotating ones; shell
tools keep the sandbox's network. hush hands each sandbox its own proxy login after every
boot, never the secret. A browser never falls back to a direct connection: while the proxy
is unreachable, its pages do not load. Rebuild the template from an image with the egress
client before turning it on; sandboxes from an older template keep browsing directly. Turning
it off later reaches a sandbox only when its desktop restarts; a paused one resumes still
going through the proxy, so keep the proxy up until then ("Turning it off" in
`infra/gcp/README.md`).

## What to expect

- One sandbox per owner, shared by all of their bots (task sessions and the workspace
  assistant included). They share its home, shell credentials, and browser sign-ins; each
  drives a screen of its own. The sandbox is tagged only with an opaque machine id
  (`hushMachineId`, an `m…` id), which does not reveal the owner. Sandbox URLs are not
  public: every request needs the sandbox's traffic token as well as the machine's
  control token.
- Stopping a computer pauses its sandbox, for every bot on it. Paused sandboxes keep
  memory and disk, are not billed for compute, and resume in about a second. A sandbox also
  pauses when its session times out (30 minutes by default). Work on the machine keeps
  its session alive; a screen or status read extends it only when the API has to
  reconnect.
- Deleting a sandbox (for example from the E2B dashboard) destroys its files for good.
- Sandboxes from before bots shared a machine (one per bot, tagged `hushBotId`) are left as
  they were, files included. hush no longer uses them and never deletes them; delete them
  from the dashboard once nothing in them is needed.
- Sandboxes Confidential bots had of their own, from before every bot shared its owner's
  machine, are left the same way: their `hushMachineId` is a bot id rather than an `m…`
  machine id. Their bots now start on the shared machine without those files and sign-ins;
  delete the old sandboxes once nothing in them is needed.
- Plan limits: Hobby (free) allows 1-hour sessions and 20 concurrent sandboxes (one per
  owner with a computer running); Pro ($150/month) allows 24-hour sessions and more
  concurrency.
- E2B can read every sandbox's contents: files, memory, and the screens.
