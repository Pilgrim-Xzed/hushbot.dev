#!/usr/bin/env bash
# Host-side smoke test for the hush computer image. Humans/CI only, not vitest.
# Builds the image, boots a disposable container with a random token, and
# exercises every control endpoint on the default screen and on two named
# screens, then the browsers and the cookie bridge between screens. Prints
# PASS/FAIL per step.
set -uo pipefail
cd "$(dirname "$0")"

IMAGE=hush/computer:local
NAME="hush-computer-smoke-$$"
PORT=$(( (RANDOM % 2000) + 17070 ))
if command -v openssl >/dev/null 2>&1; then
  TOKEN=$(openssl rand -hex 16)
else
  TOKEN=$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')
fi
BASE="http://127.0.0.1:$PORT"
FAILED=0
WORK=$(mktemp -d)
STREAM_FILE="$WORK/stream"

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

report() {
  if [[ "$2" -eq 0 ]]; then
    echo "PASS $1"
  else
    echo "FAIL $1"
    FAILED=1
  fi
}

req() { # req <path> <json-body>
  curl -fsS -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -X POST --data "$2" "$BASE$1"
}

echo "building $IMAGE"
if ! docker build -t "$IMAGE" . ; then
  echo "FAIL build"
  exit 1
fi
echo "PASS build"

# Mirror the adapter's hardened HostConfig (docker-computer.ts) so the smoke
# desktop proves it runs under the same flags the app uses.
docker run -d --name "$NAME" \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  --init \
  --pids-limit 2048 \
  --memory 2g \
  --memory-swap 2g \
  --shm-size 1g \
  -e HUSH_CONTROL_TOKEN="$TOKEN" \
  -p "127.0.0.1:$PORT:7070" \
  "$IMAGE" >/dev/null
report "run" $?

# /healthz is deliberately unauthenticated (platform liveness probes carry no
# token), so the readiness poll doubles as the no-auth assertion.
ok=1
for _ in $(seq 1 60); do
  if curl -fsS "$BASE/healthz" 2>/dev/null | grep -q '"ok":true'; then
    ok=0
    break
  fi
  sleep 0.5
done
report "healthz without token" "$ok"

# Every /v1 route must still refuse a tokenless request.
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Content-Type: application/json" \
  -X POST --data '{}' "$BASE/v1/observe" 2>/dev/null)
[[ "$code" == "401" ]]; report "v1 auth required" $?

out=$(req /v1/shell '{"command":"echo hush-$((40+2))"}' 2>/dev/null)
echo "$out" | grep -q 'hush-42'; report "shell" $?

out=$(req /v1/observe '{}' 2>/dev/null)
# A PNG's base64 always starts with iVBORw0KGgo.
echo "$out" | grep -q '"pngBase64":"iVBORw0KGgo'; report "observe" $?
echo "$out" | grep -q '"screen":{"width":1920,"height":1200}'; report "observe screen" $?

out=$(req /v1/observe '{"maxWidth":640}' 2>/dev/null)
echo "$out" | grep -q '"width":640,"height":400,"screen":{"width":1920,"height":1200}'; report "observe maxWidth" $?
echo "$out" | grep -q '"mediaType":"image/png"'; report "observe media type" $?

# The bot's own look: a JPEG (its base64 always starts with /9j/) taken once
# the screen has settled.
out=$(req /v1/observe '{"maxWidth":640,"format":"jpeg","settleMs":200}' 2>/dev/null)
echo "$out" | grep -q '"jpegBase64":"/9j/'; report "observe jpeg" $?
echo "$out" | grep -q '"mediaType":"image/jpeg","width":640,"height":400'; report "observe jpeg size" $?

# /v1/frame: a full frame names its revision and says when a hold was honoured;
# a held request on an unchanged screen answers 204 only at its deadline; the
# screen's own width is a tier.
curl -fsS -D "$WORK/frame-head" -o "$WORK/frame-body" -H "Authorization: Bearer $TOKEN" \
  -H "X-Hush-Frame-Wait: 100" "$BASE/v1/frame?maxWidth=640" 2>/dev/null
grep -a -qi '^Content-Type: image/jpeg' "$WORK/frame-head"; report "frame" $?
grep -a -qi '^X-Hush-Frame-Waited: 1' "$WORK/frame-head"; report "frame hold honoured" $?
rev=$(grep -a -i '^X-Hush-Frame:' "$WORK/frame-head" | sed -E 's/.*"revision":"([^"]+)".*/\1/')
code_time=$(curl -s -o /dev/null -w '%{http_code} %{time_total}' -H "Authorization: Bearer $TOKEN" \
  -H "X-Hush-Frame-Wait: 400" "$BASE/v1/frame?maxWidth=640&after=$rev" 2>/dev/null)
[[ "${code_time%% *}" == "204" ]]; report "frame unchanged after hold" $?
awk -v t="${code_time##* }" 'BEGIN { exit !(t >= 0.4) }'; report "frame hold waited" $?
curl -fsS -D "$WORK/frame-head" -o "$WORK/frame-body" -H "Authorization: Bearer $TOKEN" \
  "$BASE/v1/frame?maxWidth=1920" 2>/dev/null
grep -a -q '"width":1920,"height":1200' "$WORK/frame-head"; report "frame own width" $?
grep -a -qi '^X-Hush-Frame-Waited' "$WORK/frame-head"; [[ $? -ne 0 ]]; report "frame without hold says so" $?

# The stream never ends on its own: read it for a bounded time, keep a prefix,
# and ignore curl's timeout status.
curl --max-time 3 -s -H "Authorization: Bearer $TOKEN" "$BASE/v1/stream" 2>/dev/null \
  | head -c 65536 > "$STREAM_FILE" || true
grep -a -q "Content-Type: image/jpeg" "$STREAM_FILE"; report "stream" $?

code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$BASE/v1/stream" 2>/dev/null)
[[ "$code" == "401" ]]; report "stream auth required" $?

out=$(req /v1/act '{"actions":[{"type":"move","x":200,"y":200},{"type":"click","x":200,"y":200,"button":"left","double":false},{"type":"key","keys":"ctrl+l"},{"type":"type","text":"hush"},{"type":"scroll","x":200,"y":200,"direction":"down","amount":2},{"type":"wait","ms":100}]}' 2>/dev/null)
echo "$out" | grep -q '"ok":true'; report "act" $?

out=$(req /v1/fs/write '{"path":"smoke/hello.txt","content":"hi from smoke"}' 2>/dev/null)
echo "$out" | grep -q '"ok":true'; report "fs write" $?

out=$(req /v1/fs/read '{"path":"smoke/hello.txt"}' 2>/dev/null)
echo "$out" | grep -q 'hi from smoke'; report "fs read" $?

out=$(req /v1/fs/list '{"path":"smoke"}' 2>/dev/null)
echo "$out" | grep -q '"name":"hello.txt"'; report "fs list" $?

# A rejected escape must be the server's own 400, not a crash or auth error.
code=$(curl -sS -o /dev/null -w '%{http_code}' \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -X POST --data '{"path":"../etc/passwd"}' "$BASE/v1/fs/read" 2>/dev/null)
[[ "$code" == "400" ]]; report "fs escape rejected" $?

# The browsers' profiles (the owner's sessions) are no file route's to read,
# write or list.
code=$(curl -sS -o /dev/null -w '%{http_code}' \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -X POST --data '{"path":".config/chromium-screens/smoke-a"}' "$BASE/v1/fs/list" 2>/dev/null)
[[ "$code" == "400" ]]; report "profile paths refused" $?

# Named screens: a bot's own display with the same desktop, started on first
# use. The id is validated before anything starts.
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -X POST --data '{"screen":"../x"}' "$BASE/v1/observe" 2>/dev/null)
[[ "$code" == "400" ]]; report "invalid screen rejected" $?

# Two screens' first observes race: each starts its own display, once.
req /v1/observe '{"screen":"smoke-a","maxWidth":640}' >"$WORK/observe-a" 2>/dev/null &
pid_a=$!
req /v1/observe '{"screen":"smoke-b","maxWidth":640}' >"$WORK/observe-b" 2>/dev/null &
pid_b=$!
wait "$pid_a"; status_a=$?
wait "$pid_b"; status_b=$?
size='"width":640,"height":400,"screen":{"width":1920,"height":1200}'
[[ "$status_a" -eq 0 && "$status_b" -eq 0 ]] \
  && grep -q "$size" "$WORK/observe-a" && grep -q "$size" "$WORK/observe-b"
report "named screens observe in parallel" $?

# Each shell runs on its screen's display; only a named screen sets HUSH_SCREEN.
WHERE='printf %s/%s \"$DISPLAY\" \"${HUSH_SCREEN:-none}\"'
stdout_of() { sed -n 's/.*"stdout":"\([^"]*\)".*/\1/p'; }
on_default=$(req /v1/shell '{"command":"'"$WHERE"'"}' 2>/dev/null | stdout_of)
on_a=$(req /v1/shell '{"screen":"smoke-a","command":"'"$WHERE"'"}' 2>/dev/null | stdout_of)
on_b=$(req /v1/shell '{"screen":"smoke-b","command":"'"$WHERE"'"}' 2>/dev/null | stdout_of)
[[ "$on_default" == ":1/none" && "$on_a" == :*/smoke-a && "$on_b" == :*/smoke-b \
  && "${on_a%/*}" != ":1" && "${on_b%/*}" != ":1" && "${on_a%/*}" != "${on_b%/*}" ]]
report "shell runs on its screen's display" $?

req /v1/shell '{"screen":"smoke-a","command":"echo shared-$((6*7)) > smoke/shared.txt"}' >/dev/null 2>&1
out=$(req /v1/shell '{"screen":"smoke-b","command":"cat smoke/shared.txt"}' 2>/dev/null)
echo "$out" | grep -q 'shared-42'; report "screens share the home" $?

curl --max-time 3 -s -H "Authorization: Bearer $TOKEN" "$BASE/v1/stream?screen=smoke-b" 2>/dev/null \
  | head -c 65536 > "$STREAM_FILE" || true
grep -a -q "Content-Type: image/jpeg" "$STREAM_FILE"; report "named screen stream" $?

out=$(req /v1/act '{"screen":"smoke-b","actions":[{"type":"move","x":10,"y":10},{"type":"key","keys":"ctrl+l"}]}' 2>/dev/null)
echo "$out" | grep -q '"ok":true'; report "named screen act" $?

# The managed policy is what keeps owner sign-ins out of the bot-readable
# home; the image must install it where Debian's chromium reads it.
out=$(req /v1/shell '{"command":"cat /etc/chromium/policies/managed/hush.json"}' 2>/dev/null)
echo "$out" | grep -q '"exitCode":0' && echo "$out" | grep -q 'PasswordManagerEnabled'
report "chromium policy installed" $?

# Chromium must come up under the hardened flags (CapDrop ALL, 1g shm) with
# the policy in place: launch it detached, then poll for its window.
req /v1/shell '{"command":"setsid chromium >/dev/null 2>&1 &"}' >/dev/null 2>&1
ok=1
for _ in $(seq 1 60); do
  out=$(req /v1/shell '{"command":"/opt/hush/libexec/xdotool search --class chromium"}' 2>/dev/null)
  if echo "$out" | grep -q '"exitCode":0'; then
    ok=0
    break
  fi
  sleep 0.5
done
report "chromium starts" "$ok"

# The browser is an ordinary one: no DevTools pipe or port (either marks it
# automated, and sign-in pages refuse it), and the hush extension's native
# host has joined the cookie bridge. (The brackets keep pgrep from matching
# this shell's own command line.)
out=$(req /v1/shell '{"command":"! pgrep -f -- \"--remote-debugging-(pip[e]|por[t])\""}' 2>/dev/null)
echo "$out" | grep -q '"exitCode":0'; report "browser has no debugging channel" $?
ok=1
for _ in $(seq 1 40); do
  out=$(req /v1/shell '{"command":"pgrep -f -- \"cookie-hos[t].py\""}' 2>/dev/null)
  if echo "$out" | grep -q '"exitCode":0'; then
    ok=0
    break
  fi
  sleep 0.5
done
report "browser joins the cookie bridge" "$ok"

# A bot's screen gets a browser and profile of its own, on its own display.
req /v1/shell '{"screen":"smoke-a","command":"setsid chromium >/dev/null 2>&1 &"}' >/dev/null 2>&1
ok=1
for _ in $(seq 1 60); do
  out=$(req /v1/shell '{"screen":"smoke-a","command":"/opt/hush/libexec/xdotool search --class chromium && test -d .config/chromium-screens/smoke-a"}' 2>/dev/null)
  if echo "$out" | grep -q '"exitCode":0'; then
    ok=0
    break
  fi
  sleep 0.5
done
report "chromium starts on a named screen" "$ok"

# Unattended input uses the same desktop actions as an attended run. It no
# longer waits for an active-site answer from the browser extension.
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -X POST \
  --data '{"screen":"smoke-a","unattended":true,"actions":[{"type":"move","x":300,"y":300},{"type":"key","keys":"ctrl+l"}]}' \
  "$BASE/v1/act" 2>/dev/null)
[[ "$code" == "200" ]]; report "unattended input reaches its desktop" $?
out=$(req /v1/shell '{"screen":"smoke-a","unattended":true,"command":"test -n \"$DISPLAY\" && test -n \"$HUSH_SCREEN\""}' 2>/dev/null)
echo "$out" | grep -q '"exitCode":0'; report "unattended shell retains its display" $?
out=$(req /v1/shell '{"screen":"smoke-b","command":"/opt/hush/libexec/xdotool search --class chromium"}' 2>/dev/null)
echo "$out" | grep -q '"exitCode":1'; report "screens keep their own windows" $?

# Cookie bridge: a cookie a page sets on the default screen reaches a browser
# started on smoke-b, whose page keeps reporting what it sees to a local
# server's request log.
req /v1/fs/write '{"path":"smoke/www/set.html","content":"<script>document.cookie=\"hush_smoke=signed-in; max-age=3600; path=/\"</script>"}' >/dev/null 2>&1
req /v1/fs/write '{"path":"smoke/www/check.html","content":"<script>setInterval(() => fetch(\"/seen?\" + document.cookie), 500)</script>"}' >/dev/null 2>&1
req /v1/shell '{"command":"cd smoke/www && setsid python3 -m http.server 8765 --bind 127.0.0.1 >/tmp/smoke-http.log 2>&1 &"}' >/dev/null 2>&1
sleep 1
req /v1/shell '{"command":"setsid chromium http://127.0.0.1:8765/set.html >/dev/null 2>&1 &"}' >/dev/null 2>&1
sleep 3
req /v1/shell '{"screen":"smoke-b","command":"setsid chromium http://127.0.0.1:8765/check.html >/dev/null 2>&1 &"}' >/dev/null 2>&1
ok=1
for _ in $(seq 1 60); do
  out=$(req /v1/shell '{"command":"grep -q \"GET /seen?hush_smoke=signed-in\" /tmp/smoke-http.log"}' 2>/dev/null)
  if echo "$out" | grep -q '"exitCode":0'; then
    ok=0
    break
  fi
  sleep 0.5
done
report "sign-in reaches another screen" "$ok"

# A human check on a screen (the extension recognises Cloudflare's title)
# refuses the bot's input with 409 challenge; the owner's takeover passes.
req /v1/fs/write '{"path":"smoke/www/check-page.html","content":"<title>Just a moment...</title>"}' >/dev/null 2>&1
req /v1/shell '{"screen":"smoke-a","command":"setsid chromium http://127.0.0.1:8765/check-page.html >/dev/null 2>&1 &"}' >/dev/null 2>&1
ok=1
for _ in $(seq 1 60); do
  out=$(curl -s -H "Authorization: Bearer $TOKEN" "$BASE/v1/challenge?screen=smoke-a" 2>/dev/null)
  if echo "$out" | grep -q '"kind":"cloudflare"'; then
    ok=0
    break
  fi
  sleep 0.5
done
if [[ "$ok" -eq 0 ]]; then
  out=$(curl -s -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -X POST --data '{"screen":"smoke-a","actions":[{"type":"move","x":300,"y":300}]}' "$BASE/v1/act" 2>/dev/null)
  echo "$out" | grep -q '"error":"challenge"' || ok=1
  out=$(curl -s -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -X POST --data '{"screen":"smoke-a","holder":"owner","actions":[{"type":"move","x":300,"y":300}]}' "$BASE/v1/act" 2>/dev/null)
  echo "$out" | grep -q '"ok":true' || ok=1
fi
report "human check refuses the bot and not the owner" "$ok"
# The owner closes the check's tab, which leaves the screen clean.
req /v1/act '{"screen":"smoke-a","holder":"owner","actions":[{"type":"key","keys":"ctrl+w"}]}' >/dev/null 2>&1

# Sign out of all sites: every browser quits, every profile goes, the home's
# files stay, and a browser relaunched on a screen starts clean: its page
# keeps reporting an empty cookie to the log, on a path of its own so no
# report of the earlier browser counts, for long enough that a bridge still
# holding the cookie would have pushed it. Before egress turns on: a browser
# under egress proxies loopback too (<-loopback>), and egress fails closed here.
out=$(req /v1/signout '{}' 2>/dev/null)
echo "$out" | grep -q '"ok":true'; ok=$?
if [[ "$ok" -eq 0 ]]; then
  ok=1
  for _ in $(seq 1 20); do
    out=$(req /v1/shell '{"command":"! pgrep -x chromium"}' 2>/dev/null)
    if echo "$out" | grep -q '"exitCode":0'; then
      ok=0
      break
    fi
    sleep 0.5
  done
fi
report "signout closes browsers" "$ok"
out=$(req /v1/shell '{"command":"test ! -d .config/chromium && test ! -d .config/chromium-screens/smoke-b && test -f smoke/hello.txt"}' 2>/dev/null)
echo "$out" | grep -q '"exitCode":0'; report "signout removes profiles keeps files" $?
req /v1/fs/write '{"path":"smoke/www/after.html","content":"<script>setInterval(() => fetch(\"/after?\" + document.cookie), 500)</script>"}' >/dev/null 2>&1
req /v1/shell '{"screen":"smoke-b","command":"setsid chromium http://127.0.0.1:8765/after.html >/dev/null 2>&1 &"}' >/dev/null 2>&1
ok=1
for _ in $(seq 1 60); do
  out=$(req /v1/shell '{"command":"[ \"$(grep -c \"GET /after?\" /tmp/smoke-http.log)\" -ge 6 ]"}' 2>/dev/null)
  if echo "$out" | grep -q '"exitCode":0'; then
    ok=0
    break
  fi
  sleep 0.5
done
if [[ "$ok" -eq 0 ]]; then
  out=$(req /v1/shell '{"command":"! grep -q \"GET /after?hush_smoke\" /tmp/smoke-http.log"}' 2>/dev/null)
  echo "$out" | grep -q '"exitCode":0' || ok=1
fi
report "signout forgets the sign-in" "$ok"

# Egress: the first login turns it on (this container booted without
# HUSH_EGRESS). Open browsers close; then a browser started on a screen
# carries its display's proxy flag however it was started, even with none of
# the screen's environment; and with nothing at the login's address the
# listener refuses rather than connecting directly. The login is synthetic
# and goes nowhere.
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -X POST --data '{"host":"127.0.0.1"}' "$BASE/v1/egress" 2>/dev/null)
[[ "$code" == "400" ]]; report "egress login validated" $?
HEX64=$(printf '0%.0s' $(seq 1 64))
out=$(req /v1/egress '{"host":"127.0.0.1","port":9,"fingerprint":"'"$HEX64"'","username":"smoke-machine","password":"'"$HEX64"'"}' 2>/dev/null)
echo "$out" | grep -q '"ok":true'; report "egress turns on" $?
ok=1
for _ in $(seq 1 20); do
  out=$(req /v1/shell '{"command":"! pgrep -x chromium"}' 2>/dev/null)
  if echo "$out" | grep -q '"exitCode":0'; then
    ok=0
    break
  fi
  sleep 0.5
done
report "egress closes open browsers" "$ok"
# proxy_flag <port>: a pgrep pattern for it; the bracket keeps pgrep from
# matching this shell's own command line.
proxy_flag() { printf -- '--proxy-server=socks5://127.0.0.1:%s[%s] ' "${1%?}" "${1: -1}"; }
await_flag() { # await_flag <port>
  for _ in $(seq 1 60); do
    out=$(req /v1/shell '{"command":"pgrep -f -- \"'"$(proxy_flag "$1")"'\""}' 2>/dev/null)
    if echo "$out" | grep -q '"exitCode":0'; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}
display_a=$(req /v1/shell '{"screen":"smoke-a","command":"printf %s \"$DISPLAY\""}' 2>/dev/null | stdout_of)
req /v1/shell '{"screen":"smoke-a","command":"setsid chromium >/dev/null 2>&1 &"}' >/dev/null 2>&1
[[ "$display_a" =~ ^:([2-9]|1[0-9]|2[01])$ ]] && await_flag "$((30080 + ${display_a#:}))"
report "relaunched browser carries its proxy flag" $?
req /v1/shell '{"command":"env -i DISPLAY=:1 HOME=/home/hush PATH=/usr/bin:/bin setsid chromium >/dev/null 2>&1 &"}' >/dev/null 2>&1
await_flag 30081; report "browser started without the screen's env carries its proxy flag" $?
out=$(req /v1/shell '{"command":"curl -s -o /dev/null --max-time 5 --socks5-hostname 127.0.0.1:30081 http://example.invalid/; echo \"exit $?\""}' 2>/dev/null)
echo "$out" | grep -q 'exit 97'; report "egress fails closed" $?

# Restart desktop: every screen's desktop comes back (a named screen on its
# next request) and the home's files are still there.
out=$(req /v1/restart '{}' 2>/dev/null)
echo "$out" | grep -q '"ok":true' \
  && out=$(req /v1/observe '{"screen":"smoke-a","maxWidth":640}' 2>/dev/null) \
  && echo "$out" | grep -q "$size" \
  && out=$(req /v1/shell '{"screen":"smoke-b","command":"cat smoke/shared.txt"}' 2>/dev/null) \
  && echo "$out" | grep -q 'shared-42'
report "restart relaunches screens keeps files" $?

if [[ "$FAILED" -eq 0 ]]; then
  echo "smoke: all steps passed"
else
  echo "smoke: some steps FAILED"
fi
exit "$FAILED"
