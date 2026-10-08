# Cloud computer on Daytona

Operator runbook for serving `cloud` bots from [Daytona](https://www.daytona.io) sandboxes.
Cloud computers start fast and keep their files between sessions, but Daytona can read
everything in them. Confidential bots also run here, one sandbox each, with a private model
(`NEAR_AI_API_KEY`); only the model is private. The cloud slot is optional: leave
`HUSH_COMPUTER_CLOUD` unset (or `none`) to run without it, and without Confidential bots.

hush calls Daytona's REST API directly. It does not load the Daytona SDK, which opens a
WebSocket on startup and can trace all of the host's HTTP traffic.

## One-time setup

1. **Account and keys.** Create a Daytona organization and two API keys in its dashboard.
   They belong in the environment only; never commit them.
   - A runtime key with `write:sandboxes`, for the hush API. hush never deletes sandboxes,
     so it does not need `delete:sandboxes`.
   - A build key with `write:snapshots`, for the snapshot below. You can skip this key and
     create the snapshot in the dashboard instead.
2. **Publish the image for amd64.** Daytona runs only `linux/amd64` images
   (`pnpm computer:publish` builds that). It refuses the `latest`, `lts`, and `stable` tags,
   so use a version tag or a digest. A private image needs its registry added in the
   dashboard first.
3. **Build the snapshot.** With the build key in `DAYTONA_API_KEY`, run this from the hush
   repo root:

   ```sh
   pnpm computer:daytona-snapshot [<image>] [<name>]
   ```

   The default image is `docker.io/xzed/hush-computer:v0.0.5@sha256:827a9801068a012324cf81d008ef27d303ef42f17407f920b24a7f8a8ffca88c` and the default name is
   `hush-computer`. Every sandbox gets the snapshot's 4 CPUs, 8 GiB of memory, and 10 GiB of
   disk (Daytona's per-sandbox maximum), room for several bots' screens and browsers, and
   runs `start.sh` under tini each time it starts. No token is baked in: each sandbox carries
   its own machine's control token as a sandbox env var. Snapshots are regional, so set
   `DAYTONA_TARGET` (`us` or `eu`) to the region the API will use. The script is safe to
   rerun: it leaves an active snapshot alone and reactivates an inactive one (Daytona
   deactivates snapshots unused for two weeks). A snapshot's resources never change, so it
   refuses one built with others, such as an earlier hush's 2 CPUs and 4 GiB: delete that
   snapshot in the dashboard first, or pass another name and set `DAYTONA_SNAPSHOT` to it. It
   prints only the snapshot's id, name, and state.
4. **Point hush at it.** In the API environment set `HUSH_COMPUTER_CLOUD=daytona`, plus
   `DAYTONA_API_KEY` (the runtime key) and `DAYTONA_CONTROL_SECRET` (generate it with
   `openssl rand -hex 32`; each machine's control token is derived from it). Optional:
   `DAYTONA_SNAPSHOT` (default `hush-computer`), `DAYTONA_TARGET`, `DAYTONA_API_URL`, and
   `DAYTONA_AUTO_STOP_MINUTES` (default 30). The API refuses to start when
   `DAYTONA_OTEL_ENABLED` or `DAYTONA_EXPERIMENTAL_OTEL_ENABLED` is `true`.

## What to expect

- One sandbox per owner, shared by all of their cloud bots. The bots share its home, shell
  credentials, and browser sign-ins; each drives a screen of its own. The sandbox is named
  `hush-computer-<machine id>` and labeled with that id, which is opaque and does not reveal
  the owner. Previews are private: every request needs the sandbox's preview token as well
  as the machine's control token.
- Each Confidential bot gets a sandbox of its own, named `hush-computer-<bot id>` and shared
  with no other bot. It stops, starts, and keeps its files like any other.
- Stopping a cloud computer stops its sandbox, for every bot on it. The files in its home
  survive, but every process ends, including the desktops and the browser sessions; the
  next boot starts fresh ones. A sandbox also stops after 30 idle minutes. Watching any of
  its screens counts as activity; hush's status checks do not.
- A stopped sandbox's disk is billed until Daytona archives it, 7 days after it stopped. An
  archived sandbox costs nothing but takes longer to start.
- Deleting a sandbox (for example from the dashboard) destroys its files for good.
- Sandboxes from before bots shared a machine were made one per cloud bot, under the same
  `hush-computer-<bot id>` name a Confidential bot's sandbox gets. A bot never changes type,
  so hush never picks them up again; they are left as they were, files included, and never
  deleted. Delete them from the dashboard once nothing in them is needed.
- Each sandbox keeps the control token it was created with. After rotating
  `DAYTONA_CONTROL_SECRET`, delete the existing sandboxes so hush creates them again.
- Tier 1 and Tier 2 organizations can reach only essential services (package registries,
  git hosts, model providers), so bots that browse the web need Tier 3 or above. Each tier
  also caps the CPU, memory, and disk shared by all of the organization's sandboxes. A
  machine uses 4 CPUs and 8 GiB of memory of that while started, and 10 GiB of disk until it
  is archived.
- Daytona stores each sandbox's env, including the machine's control token, and can read
  every sandbox's contents, a Confidential bot's included: files, memory, and the screens. A
  sandbox's preview token is sandbox-wide: it also opens Daytona's toolbox, which can run
  commands. hush never logs either token.
