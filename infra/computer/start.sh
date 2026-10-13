#!/usr/bin/env bash
# Entry point for the hush computer: prepare the home, then hand over to the
# control server, which brings up every screen's X desktop (the default screen
# at once, a bot's screen on first use) and installs its own SIGTERM handler,
# so `docker stop` stays prompt.
set -uo pipefail

export HOME="${HOME:-/home/hush}"

# The home may be an empty bind mount: the provider creates the host dir for
# uid 1000 (this process), so recreate the expected layout here, not in the
# image layer the mount would hide. Fail fast when the mount is not writable
# (a Linux host whose data dir is owned by another uid) so the health check
# reflects the broken state instead of every later tool call failing.
if ! mkdir -p "$HOME/Desktop" 2>/dev/null; then
  echo "home is not writable by uid $(id -u); chown the host data dir (data/homes/<machineId>) to 1000:1000" >&2
  exit 1
fi
cd "$HOME"

# control.py drives every screen with this xdotool, kept off PATH so a bot's
# shell does not find it (Dockerfile). Without it no screen can come up, so
# say that plainly rather than as a display that never starts.
if [ ! -x /opt/hush/libexec/xdotool ]; then
  echo "xdotool is missing from /opt/hush/libexec" >&2
  exit 1
fi

# Stale locks survive an unclean stop when /tmp is a volume. Nothing serves a
# display yet, so every lock on control.py's displays (:1, and :2 to :21 for
# its MAX_SCREENS named screens) is stale.
for display in $(seq 1 21); do
  rm -f "/tmp/.X$display-lock" "/tmp/.X11-unix/X$display" 2>/dev/null || true
done
mkdir -p /tmp/.X11-unix 2>/dev/null || true

exec python3 /opt/hush/control.py
