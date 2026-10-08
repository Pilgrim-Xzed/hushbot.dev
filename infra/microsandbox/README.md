# Local computer on microsandbox

Operator runbook for serving `container` (Local container) bots from
[microsandbox](https://docs.microsandbox.dev) instead of Docker. An owner's container bots
share one computer, a microVM with its own kernel: hardware isolation from the host rather
than a shared-kernel container. The bots share its home, shell credentials, and browser
sign-ins, and each drives a screen of its own. Like the Docker computer, it stays on this
machine and stops when the machine sleeps. Starting it requires an active Hush subscription;
there is no separate hosted computer provider charge.

## Requirements

- An Apple silicon Mac, or Linux with KVM. `msb doctor` checks the host.
- The `msb` CLI. hush looks for it in `HUSH_MSB_PATH`, then `~/.microsandbox/bin/msb`, then
  `PATH`. Install it with the official installer
  (`curl -fsSL https://install.microsandbox.dev | sh`; see the
  [docs](https://docs.microsandbox.dev)). hush never installs or updates it.
- `pgrep` and `lsof` (both ship with macOS and most Linux distributions), for the port
  check below.
- Docker, the first time only, to build the computer image and hand it to msb.

## Enable it

In the API environment set `HUSH_COMPUTER=microsandbox`. `HUSH_COMPUTER_IMAGE` (default
`hush/computer:local`) and `DATA_DIR` mean the same as for Docker, so a computer keeps its
home under `DATA_DIR/homes/<machine>` when you switch. hush refuses to start if msb can't be
found.

## The image

msb can't build images or read Docker's image store. Build the image with Docker, then copy
it into msb's cache:

```sh
docker build -t hush/computer:local infra/computer
docker save hush/computer:local | msb load
```

On a computer's first boot hush runs that `docker save | msb load` itself when the image is
missing and Docker is available; otherwise it says to. Sandboxes are created with
`--pull never`, so msb never contacts a registry. After rebuilding, load the image again:
stopped computers move to the new image on their next boot; their homes are kept.

## How a computer boots

msb doesn't run an image's ENTRYPOINT, and `msb start` doesn't re-run a startup command.
hush therefore creates each sandbox with a persisted PID 1 handoff that runs on every boot,
including after a crash:

```
tini -- setpriv --reuid=1000 --regid=1000 --clear-groups --no-new-privs
     --bounding-set=-all --inh-caps=-all /opt/hush/start.sh
```

tini reaps zombies, and setpriv drops to the image user with no capabilities and no new
privileges (what the Docker computer gets from `CapDrop ALL` and `no-new-privileges`). The
image must contain `/usr/bin/tini`; images from the current `infra/computer/Dockerfile` do,
and hush says to rebuild when it doesn't. hush never uses `--init auto`, which boots systemd
in this image.

Each sandbox is named `hush-computer-<machine>`, after an opaque id derived from the owner,
and labelled `hush.managed=true` and `hush.machineId=<machine>`. List them with
`msb ls --label hush.managed=true`. hush leaves any sandbox without that label alone.

A computer gets 4 vCPUs (fewer on a host with fewer cores), an 8 GiB memory ceiling that is
allocated only as used, and an 8 GiB writable root: room for several bots, each with a
browser on its own screen.

Earlier versions gave every bot its own sandbox (`hush-computer-<bot>`) and home
(`DATA_DIR/homes/<bot>`). hush no longer uses them and never touches them: copy anything you
want from an old home into the new one, then remove the old sandbox with `msb rm`.

## The port check

The control server is published on a loopback port that hush picks. msb fails to bind a
taken port silently: the VM still boots, and whatever already holds the port would receive
the computer's control token. So after every create or start, and before the token is sent, hush
confirms with `pgrep` and `lsof` that the listener belongs to that sandbox's own VM process.
It confirms again every few seconds while the computer is in use, and before each screen
stream: a live VM process alone proves nothing, because its listener can die while it runs
and process ids are reused.

If the check fails, hush sends nothing. When the check can't run, the boot fails and the
sandbox is kept. Otherwise hush restarts the sandbox once, since a start right after a stop
can lose the port to the old VM. If another program still holds the port, hush removes the
sandbox and creates it again on a fresh port (the home survives; the VM's root disk
doesn't). If nothing holds it, the boot fails and the sandbox is kept. If the fresh port is
taken too, the boot fails with "The computer's port is taken by another program."

## Privacy

- The control token reaches msb only through its environment, never its argv. msb stores it
  in `~/.microsandbox/db/msb.db`, much as Docker keeps it in `docker inspect`.
- Bot commands go over the control API only, never `msb exec`, whose output msb writes to
  its logs.
- No telemetry. In msb's source, the only network calls are `msb self update`, the opt-in
  cloud backend, and registry pulls. hush runs msb with `MSB_BACKEND=local` and strips
  `MSB_API_KEY`, `MSB_API_URL`, and `MSB_PROFILE`, because 0.6.x picks the cloud from
  `MSB_API_KEY` alone. `msb metrics` sampling stays on this machine.
- By default a sandbox reaches the public internet only. The LAN, the host, and cloud
  metadata addresses are blocked, which is stricter than Docker's default bridge.

## Versions

Tested on msb 0.6.1. Upgrade to 0.7.5 or later (`msb self update`): earlier versions don't
pass the guest's connection close to host clients on published ports, which can stall
responses.

## Test against real msb

```sh
HUSH_MSB_TESTS=1 pnpm --filter @hush/adapters test
```

It runs the shared computer conformance suite against a real sandbox and removes it after.
