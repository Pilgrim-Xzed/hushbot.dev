# Owner-device egress: design and spike (2026-10-09)

The consent-based residential IP from `docs/research/captcha-and-bot-detection.md` §4.2: a bot's
Cloud browser leaves the internet from its owner's own Mac, because the owner said so. This
document decides the topology, the sandbox side, the desktop side, the Cloudflare interaction
and the rollout, and reports a dependency-free spike that proves the mechanics. Vendor facts
were re-fetched from primary docs today; claims marked *estimate* or *uncertain* are ours.

Scope rule, inherited from the research doc: nothing here solves, bypasses or evades a CAPTCHA
or a bot-detection system. The product's policy stays "stop and hand the live desktop to the
owner on the same machine". Owner-device egress changes **where** the bot's honest browser
comes from, not **what** it is, and it does so with the owner's explicit, revocable consent.
Pooled, rented or rotating residential proxies remain out (research doc §5): one link is one
owner's own device, used only by that owner's bots.

Related: `docs/research/captcha-and-bot-detection.md` (§1 causes, §3.2 egress ranges, §4.1
challenge handoff, §4.2 this feature, §4.3 hush-owned static egress, §5 what not to do).

## Summary

- **Topology: (a) a hush-hosted relay, with an end-to-end encrypted tunnel inside it.** The Mac
  is behind NAT and asleep half the day; an outbound WebSocket from the desktop app to a small
  relay is the only shape that works on every network with no listening port on the owner's
  machine. The relay must be a byte pump: the sandbox and the desktop run TLS 1.3 inside the
  link, pinned to each other, so the relay sees endpoints, byte counts and timing but never a
  destination host. (b) direct WebRTC is the phase-3 latency upgrade behind the same local
  SOCKS port; (c) the owner's Mac as the whole computer is the complementary "do this step in
  your own browser" path, not a replacement.
- **Sandbox side: a tunnel client in the image, not the provider-level proxy.** Chromium gets
  `--proxy-server=socks5://127.0.0.1:<port>` pointing at a loopback SOCKS5 listener the control
  server runs per opted-in screen. Chromium always resolves names on the proxy side for SOCKS5,
  so DNS happens on the Mac and the sandbox resolver never sees the bot's browsing. Only the
  browser is routed; shell tools, the control server and the model stay on the datacenter
  network (the model is called from the API process, never from the sandbox). An outage fails
  closed: the listener keeps answering and refuses every CONNECT, the page shows a proxy error,
  `/v1/observe` reports `egress: "owner-offline"`, and the run pauses or calls `ask_owner`.
  Datacenter fallback exists only as an explicit owner setting, off by default.
- **Desktop side: an Electron `utilityProcess`** owned by main, started while any egress grant is
  active, holding one outbound link per granted bot, authenticated by a per-bot link secret the
  API mints for the session (hash stored, never logged, no PII). Consent mirrors the existing
  local-computer grant (`allowLocal` / `revokeLocal`): per bot, visible in the computer panel as
  "Through your Mac", revocable instantly. Hard limits: 64 streams per link, ports 80/443 only,
  never a loopback, LAN, link-local or CGNAT destination, a bandwidth cap, zero listening sockets.
  Quit, sleep or revoke closes the link and the sandbox fails closed within seconds.
- **Cloudflare:** `cf_clearance` is bound to the visitor and device and a solve from a different
  IP is invalid; a stable owner IP plus the persistent per-screen profile keeps one solve valid
  for its lifetime, and the Take over flow (same Chromium, same profile, now also the owner's own
  IP) composes cleanly. Expect fewer challenges, not zero; measure it.
- **Spike (topology (a), Node 24 built-ins only, 13 passing tests):** SOCKS5 with username and
  password on the sandbox side, a minimal RFC 6455 endpoint for the desktop link, a stream mux
  with per-stream windows, remote DNS proven with a `.invalid` hostname only the desktop can
  resolve, fail-closed on desktop loss, link replacement, a LAN guard, and +0.7 to +0.9 ms p50
  added per request on loopback across two runs. Protocol in Appendix A; limits in Appendix B.

## 1. The problem, in one paragraph

Cloud bots sit on ephemeral, shared Google Cloud addresses (E2B: "no dedicated or static egress
IP addresses on any plan (including Enterprise)") or undocumented shared Daytona region
addresses, so every site sees a scraper-neighbourhood datacenter IP and a never-seen device,
and Cloudflare's clearance cookies die with the next rotation (research doc §1, ranks 1 and 2).
The `container` type already has residential egress because it runs on the owner's host; the
Cloud type is where the problem lives. Owner-device egress gives a Cloud bot the same network
the owner browses from, with the owner's consent, and keeps hush's servers out of the data.

## 2. Vendor and platform facts (fetched 2026-10-09)

| Fact | Source |
| --- | --- |
| E2B BYOP routes traffic "through a SOCKS5 proxy you operate". Auth is optional: `username` per RFC 1929 (≤255 bytes), `password` "only valid together with `username`". Set per sandbox as `network.egressProxy { address: 'host:port', username, password }`, changeable on a running sandbox with `updateNetwork` (each update replaces the whole network config). | https://docs.e2b.dev/network/byop |
| E2B BYOP reachability: "Make sure the proxy is reachable from the public internet before you point sandboxes at it"; a hostname resolving to a private range is rejected. Fails closed: unreachable or non-SOCKS5 proxy means connections fail, no direct fallback. | same |
| E2B BYOP is "currently in private beta" (contact support); error otherwise: "Egress proxy (network.egressProxy) is not enabled for this team." Not available on self-hosted `e2b-dev/infra`. | same |
| E2B BYOP is TCP only: UDP "including DNS and QUIC or HTTP/3, is not tunneled"; "UDP DNS to 8.8.8.8:53 leaves directly, outside BYOP". Hostnames reach the proxy as `ATYP=domain` only for `allowOut` domain entries; IP literals go as IPs. | same |
| E2B egress: "ephemeral, rotating IPs" on Google Cloud, regions `us-west1` (all plans), `europe-west1` and `asia-southeast1` (Pro and above, on request); "E2B does not publish a list of egress CIDRs"; for a stable IP "tunnel sandbox traffic through a proxy server you own". | https://docs.e2b.dev/faq/egress-ip-ranges |
| Daytona `outboundProxyUrl`: schemes `http`, `https` only; credentials allowed in userinfo; "Set only at create time"; ≤2048 chars; host must not be localhost or a private/loopback/link-local literal. Enforced by setting `HTTP_PROXY`/`HTTPS_PROXY` in the sandbox: "Clients that ignore these variables can bypass the proxy"; Daytona advises pairing it with `domainAllowList`. | https://www.daytona.io/docs/en/network-limits/ |
| Daytona `networkAllowList` (IPv4 CIDRs, ≤10) / `networkBlockAll`: tier 3 and 4 only, strict, updatable while running with `WRITE_SANDBOXES`. | same |
| Chromium and SOCKS5: "Chrome has no equivalent option and will always use proxy side resolution"; "SOCKSv5 is only used to proxy TCP-based URL requests" (no UDP, so no QUIC). A single proxy with no `DIRECT` in the list fails with `ERR_PROXY_CONNECTION_FAILED`; implicit bypass covers `localhost`, `127.0.0.1/8`, `[::1]`, link-local. | https://chromium.googlesource.com/chromium/src/+/HEAD/net/docs/proxy.md |
| Electron `utilityProcess.fork` "creates a child process with Node.js and Message ports enabled", via Chromium's Services API; talks to main over `MessagePortMain`; `stdio` configurable; only after `app` `ready`. | https://www.electronjs.org/docs/latest/api/utility-process |
| Node 24 ships a global WHATWG `WebSocket` client (`typeof WebSocket === "function"` on v24.18.0, checked locally); a client may only `close()` with 1000 or 3000–4999. | local check; https://nodejs.org/api/globals.html |

Consequences for the design: E2B's provider-level proxy cannot carry DNS (the browser would
resolve through the datacenter resolver and only then connect), is beta-gated, and is per
sandbox; Daytona's cannot do SOCKS, is create-time only and is advisory for anything that
ignores `HTTP_PROXY`. Neither is a dependable foundation, both work as an optional enforcement
backstop. The dependable foundation is Chromium's own `--proxy-server` plus a client inside the
image, which hush controls on every provider (`infra/computer/desktop/etc/chromium.d/90-hush`
already composes flags from the screen's environment).

## 3. Topology

### 3.1 The three options

**(a) Relay hosted by hush.** The desktop app dials out to a relay over WebSocket (the Mac is
behind NAT, often double NAT or CGNAT on African and mobile networks, and must never expose a
port). The sandbox reaches the same relay. Each browser connection is a stream multiplexed over
the owner's link. The relay pairs the two links by an opaque link id and pumps bytes.

**(b) Direct sandbox to desktop.** A WebRTC data channel (ICE with STUN, TURN as fallback),
signalled through the API. When ICE succeeds the path is sandbox to Mac with no hush server in
the data; when it does not (symmetric NAT, CGNAT, corporate networks) TURN is a relay again,
and TURN sees exactly what (a)'s relay sees. Needs a WebRTC stack in two non-browser processes:
Node has none built in and neither does Python, so it is a dependency in the desktop app and in
the image (`node-datachannel`/`werift` class, or a Go/Rust sidecar), plus signalling routes.

**(c) The owner's Mac as the whole computer.** The existing "local" surface
(`ComputerSurface "local"`, `localComputerFor`, `LocalComputerGrant`): the bot operates the
owner's own desktop, so egress is trivially the owner's. The real `host` backend does not exist
(`apps/api/src/runtime.ts`: `HUSH_COMPUTER_HOST=macos` "is not available yet"). It also has
different semantics: no isolation from the owner's files and sessions, and the owner cannot use
the Mac while the bot does. It is the right answer to "do this step in your own browser" and the
strongest human-supervised context; it is not a way to give the Cloud computer a network.

### 3.2 Comparison

| Criterion | (a) relay | (b) direct + TURN | (c) Mac as computer |
| --- | --- | --- | --- |
| What hush's servers see | Relay: owner IP (transient), sandbox IP, link id, bytes, timing. With the E2E layer (§3.3) **no destination host or port**; without it, every `host:port`. API: grants and link ids only. | API: ICE candidates in signalling (owner's public and LAN addresses, must pass through unstored). TURN, when used: as (a) with E2E (the data channel is DTLS-encrypted anyway). Direct: nothing. | Nothing new; the local surface already streams the owner's screen to the owner through the API. |
| Mac offline, asleep, lid closed | Link drops in ≤45 s (liveness) or at once on `powerMonitor` suspend; sandbox fails closed; reconnect on resume with backoff. | Same, plus ICE restarts on every network change (slower). | The computer itself is gone; the bot cannot run at all. |
| Network change (Wi-Fi to tether) | Reconnect, in-flight TCP streams die, pages show a reset, bot re-observes. | ICE restart or full renegotiation; same stream loss. | n/a |
| WAN legs per browser connection | 3: sandbox→relay, relay→Mac, Mac→site. Added RTT ≈ RTT(sandbox,relay) + RTT(relay,Mac) + RTT(Mac,site) − RTT(sandbox,site). | 2 when direct: sandbox→Mac, Mac→site; 3 via TURN. | 1: Mac→site. |
| Added latency, owner in Europe, sandbox in `us-west1` (*estimate*, §3.4) | ≈ +150–200 ms per RTT; ≈ +0.5–0.8 s on a first page's TTFB | ≈ +140–170 ms per RTT | 0 |
| Added latency, owner in West/East Africa (*estimate*) | ≈ +250–350 ms per RTT; ≈ +1–1.4 s TTFB | ≈ +230–330 ms per RTT | 0 |
| Bandwidth and cost | Relay carries every browser byte twice (in and out): ≈ $0.01–0.04 per busy bot-hour at ~$0.08–0.12/GB cloud egress for 100–300 MB (*estimate*). Owner's **uplink** carries the bot's downloads back to the relay: cap it. | Direct: owner's uplink only. TURN: as (a). | Owner's connection only, no doubling. |
| Complexity | Low: WebSocket, SOCKS5, a mux, TLS with pinned keys, all in the standard libraries of Node and Python. One stateless service to run. | High: WebRTC dependency in two runtimes, STUN/TURN operations, signalling and candidate privacy. | High elsewhere: a signed macOS control daemon, accessibility permissions, input injection, screen capture; it is its own roadmap item. |
| Privacy cost to the owner | Sites see the owner's IP for the bot's browsing (the point). A site that blocks the IP blocks the household. | Same. | Same, plus the bot acting on the owner's real sessions. |

### 3.3 What the relay can see, and the end-to-end layer

Without more, a SOCKS stream over the link lets the relay read every CONNECT target. The fix is
a tunnel inside the tunnel: the sandbox's client and the desktop's client run **TLS 1.3 to each
other over the WebSocket link**, with the mux frames (Appendix A) inside the TLS stream. Both
runtimes have it in the standard library (Python `ssl`, Node `tls`), which is why TLS and not
Noise (no stdlib Noise on either side). Keys:

- The desktop generates a per-bot X25519/Ed25519 keypair when the owner grants egress and keeps
  the private key in the app's user data (as the pet position and theme are kept today, via
  `small-file.ts`); it sends the certificate's SHA-256 fingerprint to the API with the grant.
- At boot the API hands the control server (`infra/computer/control.py`, over the existing
  bearer-token control channel) the relay URL, the link id, the link secret, the desktop
  fingerprint and a freshly generated sandbox keypair; the API passes the sandbox fingerprint
  to the desktop over its authenticated RPC. Each side pins the other's fingerprint; ALPN
  `hush-egress/1`; no certificate authority, no hostnames.
- The relay sees two WebSockets whose payload is TLS records. It pairs them by link id and
  pumps bytes. It does not parse frames at all when E2E is on.

What remains visible to the relay: the owner's public IP as the link's source address (which the
relay must hold in memory only and never store, invariant 1), the sandbox provider's source
address, the opaque link id, total bytes per direction, and timing. Stream boundaries, hosts,
ports and content are not visible. What this layer does **not** protect against: the API, which
hands out both fingerprints and already controls the sandbox (E2B can read the sandbox's memory,
as `e2b-computer.ts` documents). The honest claim is "hush's relay and its operators cannot see
where your bot browses, and the API never carries it", not "hush cannot in principle". That is
the same trust the owner already extends to the control channel, and it lets a relay be hosted
anywhere, including by an enterprise on its own infrastructure, without extending trust to it.

### 3.4 Latency model

For one browser connection through (a): the sandbox-side client receives Chromium's SOCKS
CONNECT on loopback (negligible), sends OPEN, and gets OPENED back after one full-path RTT
(sandbox↔relay↔Mac) during which the Mac performs DNS and the TCP handshake to the site. Then
TLS 1.3 to the site costs one more full-path RTT, and each sequential request one more. A full-
path RTT ≈ RTT(sandbox,relay) + RTT(relay,Mac) + RTT(Mac,site). Public inter-region figures put
`us-west1`↔Western Europe at roughly 130–150 ms, Western Europe↔Lagos or Nairobi at roughly
100–180 ms depending on cable path, and a residential Mac↔CDN edge at 10–40 ms (*estimate*;
measure in phase 1). Placing the relay in the sandbox's region or in Europe gives about the same
total; what helps is creating the sandbox in the region nearest the owner (E2B `europe-west1`
and `asia-southeast1` exist on Pro and above, Daytona `us`/`eu`), which also shortens the
owner's live screen stream. HTTP/2 and connection reuse amortise the per-connection cost; the
visible effect is a slower first paint, not a slower page.

The spike measured the processing overhead of the whole chain on one machine (curl → SOCKS5
relay → WebSocket → desktop → site, 30 alternating samples per run, two runs): direct p50
0.29 and 0.42 ms, through the tunnel p50 1.00 and 1.36 ms, so **+0.71 and +0.94 ms p50, +0.85
and +1.06 ms p90** added by framing, the mux and two extra loopback hops. The WAN RTTs above are
the real cost; the software is not.

### 3.5 Recommendation

Build (a) with the E2E layer, keeping the sandbox-side contract fixed as "a SOCKS5 listener on
loopback that the control server owns", so the transport behind it can become (b) in phase 3
without touching Chromium flags, the control protocol or the consent model. Pursue (c) on its
own merits as the "your own browser" path.

## 4. Sandbox side

**Client.** `infra/computer/egress.py` (stdlib `asyncio` + `ssl`), started and supervised by
`control.py` like the cookie bridge. One process per machine; one loopback SOCKS5 listener per
opted-in screen (ports from a fixed range, say 1080 + screen number), each bound to that bot's
link. A screen whose bot has no grant gets no listener and no flag: its Chromium stays on the
datacenter network exactly as today.

**Chromium.** `90-hush` appends, only when the screen's environment carries
`HUSH_EGRESS_PROXY=127.0.0.1:<port>` (validated like `HUSH_SCREEN` is today):
`--proxy-server=socks5://127.0.0.1:<port>`. Chromium sends the hostname to a SOCKS5 proxy and
never resolves it itself, so this alone is `socks5h`; the sandbox's `/etc/resolv.conf` never
sees a browsing lookup. QUIC is not attempted through SOCKS (TCP only), which matches the
tunnel's TCP-only nature. Add the managed policy `WebRtcIPHandling: disable_non_proxied_udp`
to `desktop/etc/chromium-policies.json` so a page's WebRTC cannot send UDP around the proxy
from the sandbox. Keep the implicit loopback bypass (the hush extension's native messaging host
is a unix socket, unaffected). Flags are read at launch: when a grant toggles while a browser is
open, `control.py` stops that screen's Chromium through the existing SIGTERM path (profiles are
written) and the next launch picks up the new environment.

**Credentials.** Not in the sandbox environment: Daytona stores the env (`daytona-computer.ts`
notes it keeps the control token), and E2B's `runBackground` env is visible to every uid-1000
process. Instead the API pushes `{screen, relay, link, secret, peerFingerprint, keypair}` over
the authenticated control channel (`POST /v1/egress`) at boot and on every grant change, held in
memory by `control.py`, rotated per boot. The link secret is the per-bot session credential of
§5; its hash is what the API stores.

**What must not use the tunnel.** Only Chromium gets the flag. `curl`, `pip`, `apt`, the bot's
shell commands, the control server's own traffic (inbound through the provider's proxy), the
cookie bridge (local) and screen capture stay on the datacenter network: the owner consented to
host the bot's **browsing**, not its downloads, and the owner's IP must not be exposed to every
package mirror the bot touches. The model is never called from the sandbox: `AgentRuntime` and
`privateRuntime` run in `apps/api`, so model traffic is unaffected by anything here, and a
Confidential bot's private model stays exactly as private as before. Do not set `HTTP_PROXY`
machine-wide.

**Provider-level proxy as a backstop, not the mechanism.** E2B BYOP (when out of beta) and
Daytona `outboundProxyUrl` can point at the relay's SOCKS/HTTP front to catch a process that
ignores the flag, and E2B `denyOut`/Daytona `networkAllowList` can forbid direct egress from
the browser's ports. Each costs something: BYOP routes the whole sandbox through the owner,
contradicting the previous paragraph, and still leaks DNS ("UDP DNS to 8.8.8.8:53 leaves
directly"); Daytona's is create-time and HTTP-only. Decide per deployment; the default is off.

**Outage, fail closed.** The listener stays up and answers every CONNECT with SOCKS reply `0x03`
(network unreachable) while the link is down, so Chromium renders a clear proxy error rather
than hanging, and nothing ever falls back to the datacenter path by accident. `control.py`
reports the state in `/v1/observe` as an optional `egress: "owner" | "owner-offline" | "off"`,
carried through `ObserveResponseSchema` and `ComputerScreenshot` like the window title the
research doc proposes. The executor, on `owner-offline`, appends a text part ("Your owner's Mac
is offline, so the browser cannot reach the web. Wait, or call ask_owner.") and, for scheduled
runs, ends the step with a surfaced failure (same shape as research doc §4.1 item 3). The
optional fallback is a per-bot owner setting, off by default, with copy that says what it does:
"When your Mac is away: pause (default) / use the cloud network". In fallback the same loopback
listener dials directly from the sandbox and resolves through the sandbox resolver, the flag
never changes, and the state reads `egress: "cloud-fallback"` so the panel shows it. Note that
switching IPs invalidates Cloudflare clearance (§6), so fallback trades one challenge for a
stall.

## 5. Desktop side

**Where it lives: an Electron `utilityProcess`.** Main owns the policy, the window and the
bridge; a Node-enabled child owns sockets. It is crash-isolated (a bug or a CPU spin in the
tunnel never freezes the UI), it has no renderer and no window, it runs the same bundled code
on every platform, and main can kill it instantly. Alternatives rejected: the main process
(grows the privileged surface that `lockToOrigin`, `restrictPermissions` and the preload keep
small, and a busy socket loop competes with window events); a separate sidecar daemon (survives
app quit, which is exactly what the consent model must not allow, and needs its own installer,
signing and updater). The child gets its configuration over `MessagePortMain` and reports state
back (connected, offline, bytes) for the panel; the renderer never talks to it directly, and
the preload exposes nothing new beyond a read-only state subscription, like `updater.subscribe`.

**Authentication.** The desktop already holds the owner's session in `session.defaultSession`
(the bundled renderer's `passThrough` fetch sends cookies "exactly as from a browser"). Main
calls a new authed RPC `computer.egressLink({ botId })` through that session; the API checks
the grant, mints an opaque link id and a 32-byte secret, stores only `sha256(secret)` with the
grant (the account-number rule, invariant 2), registers the link with the relay, and returns
`{ relay, link, secret, peerFingerprint, expiresAt }`. Main forwards it to the child over the
port. The secret appears in no URL, no header and no log: it travels inside the first frame of
the link (HELLO), as the spike does, and the relay closes a link that does not prove it within
five seconds. Links expire with the session; a renewed session mints a new one. No device name,
no hostname, no IP is ever sent or stored: the grant carries the same opaque, device-generated
`deviceId` the local grant uses.

**Consent UX.** Same shape as the local-computer grant: `EgressGrant { botId, deviceId,
createdAt, revokedAt }` in `packages/core`, `computer.allowEgress` / `computer.revokeEgress` RPCs
next to `allowLocal` / `revokeLocal`, and an `EgressState { connected, since }` on the wire with
no device fields (as `localGrantState` strips `deviceId`). In the computer panel a single
switch per bot, "Through your Mac", with the one-line consequence beneath it: "Sites will see
your Mac's address." While it is on and the link is up, the panel and the computer's status show
"Browsing through your Mac"; while the Mac is unreachable, "Your Mac is offline". Revocation
is one tap and is instant: the API marks `revokedAt`, tells the relay to drop the link (every
stream resets), tells the control server to put the listener in refuse mode, and main stops the
child if no other grant remains. Enterprise and team admins get a policy to disable the feature.
No settings page prose; the switch and its two states are the whole UI.

**Resource limits** (the first four already enforced by the spike's desktop):

- 64 concurrent streams per link; further CONNECTs get SOCKS `0x01`.
- Destination policy: ports 80 and 443 (plus 8443 if a site needs it, behind a setting); never
  loopback, RFC 1918, link-local, CGNAT (`100.64/10`), multicast, unspecified or IPv4-mapped
  variants of those, checked **after** resolution so a DNS answer cannot point the sandbox at the
  owner's LAN (rebinding guard). The sandbox never reaches the Mac itself or anything on its
  network.
- Per-stream windows of 256 KiB each way, so a slow site or a stalled browser bounds memory
  to a few tens of MiB per link.
- A bandwidth cap (token bucket, default around 8 Mbit/s, settable) because the bot's downloads
  travel back up the owner's uplink; a new-connection rate cap (about 20/s) because a runaway
  page must not look like a scanner from the owner's address.
- No listening sockets, ever. The link is outbound; the child binds nothing.
- The child never logs destinations; it counts bytes and connections for the panel only.

**When the desktop app quits, sleeps or changes network.** `before-quit` closes the link with a
GOAWAY; the relay drops it and the sandbox fails closed within a round trip, so a bot mid-task
sees a proxy error and pauses, never a silent switch to the datacenter path. `powerMonitor`
`suspend` closes the link the same way; `resume` reconnects with the backoff the spike uses
(0.5 s doubling to 5 s), the pattern `retryMain` already follows for the window. A network
change surfaces as a dropped socket: streams in flight die with a reset, the client reconnects,
and a reconnecting link for the same id **replaces** the stale one on the relay (proven in the
spike) so a half-dead connection behind NAT cannot block the new one. The relay pings every 15 s
and drops a link silent for 45 s. If the desktop is not running at all, the grant stays, the
panel says "Your Mac is offline", and the bot waits or asks.

## 6. Cloudflare interaction

Why a stable owner IP plus a persistent profile matters (research doc §1, rank 2, with
Cloudflare's own wording): `cf_clearance` is "securely tied to the specific visitor and
device", it lasts the site's Challenge Passage (30 min default), and "if you receive the
Challenge from one IP and solve it using another IP, the solve is not valid". Today a Cloud bot
loses on both halves: the IP rotates under the cookie, and a new sandbox is a never-seen device.
With owner-device egress the bot's browser presents, for every request, the owner's residential
address (as stable as the owner's ISP lease, typically days to weeks, longer on fixed lines)
together with its persistent `--user-data-dir` profile (which survives E2B pause/resume and
Daytona stop/archive). One solve, one device, one address: the clearance stays valid for its
natural lifetime, `__cf_bm` session smoothing sees a continuous session instead of a parade of
first-time clients, and the address carries the reputation of a household rather than of a
sandbox fleet.

How the take-over flow composes: a challenge is a stop-and-handoff (research doc §4.1). The
owner takes over the bot's own Chromium through `/v1/act`, on the bot's own profile, and now the
request that solved the challenge and the bot's next request leave from the **same IP**, which
is also the owner's own. Cloudflare's two binding conditions (same device, same IP) hold by
construction, so a solve is not wasted on the next navigation the way it can be today when an
E2B address rotates between the challenge and the bot's follow-up. The cookie bridge should
still stop copying `cf_clearance`, `__cf_bm` and `cf_chl_*` between screens (research doc §4.4):
each screen is its own device and now shares an address with its siblings, which makes a
copied device-bound cookie a loop trigger, not a shortcut.

Caveats to measure rather than assume: Cloudflare runs a named residential-proxy detection (the
research doc cites ID 50331651 forcing a low score). Commercial residential proxies look like
many unrelated clients and fingerprints behind rotating consumer addresses; one owner's bots on
one owner's address, never rotated, never shared, with persistent profiles, is the shape of a
household, and §5 of the research doc is the guard rail that keeps it so (no pooling, no
rotation after a block, no identifier in the UA). A hard block (Cloudflare 1006/1007, Imperva
"Error 16") now blocks the owner's household address too, so the bot must stop on the first
block and tell the owner, not retry. Mobile and CGNAT addresses change more often; the result is
a fresh challenge and a handoff, which is the designed outcome. Mirroring the owner's timezone
into that bot's profile (research doc §4.6) is a coarse location signal and stays a separate
opt-in; the IP's geolocation and the clock will otherwise disagree for an owner far from
`us-west1`, and creating the sandbox in the owner's region (§3.4) helps here too.

## 7. Rollout

**Phase 0, spike (this document).** Topology (a) mechanics proven offline in a throwaway
prototype outside the repo (§8, Appendix A and B). Nothing ships.

**Phase 1, internal (behind a flag).** `infra/computer/egress.py` and the `/v1/egress` control
route; the `HUSH_EGRESS_PROXY` branch in `90-hush` and the WebRTC policy; the optional `egress`
field in `ObserveResponseSchema`/`ComputerScreenshot` and the executor text; `EgressGrant`, the
two RPCs and the hashed link secret in `packages/core` and `apps/api`; the `utilityProcess`
client in `apps/desktop` with the destination policy and caps; a stateless relay service (one
small Node process under `infra/`, deployable next to the API or on the GCP pilot) that pairs
links and pumps bytes; the E2E TLS layer with pinned fingerprints. Dogfood on the team's own
bots. Every test deterministic and offline: the spike's test is the template (a loopback site,
a `.invalid` name, fail-closed and replacement cases, the LAN guard), plus conformance tests for
the Python client against the same frames.

**Phase 2, opt-in beta.** The panel switch and states, instant revocation end to end, the
"When your Mac is away" setting (pause by default), admin disable, region pinning of new
sandboxes to the owner's region, the honest copy on the public `/bot` page (research doc §4.8):
"a bot may browse through its owner's own device with the owner's consent; hush never solves
CAPTCHAs or evades bot detection". Pair with research doc §4.1 (challenge detector) so the
metric below means something.

**Phase 3, latency and reach.** Evaluate (b) behind the unchanged loopback SOCKS contract for
owners on high-RTT paths; finish (c) as its own surface; consider hush-owned static egress
(research doc §4.3) for owners who are offline and have opted into the cloud fallback.

**Metrics (aggregate counts and durations only, keyed by opaque bot id; never a URL, a host,
a title, an IP or a body):** challenge-detected events per browsing hour, before and after
egress is on, from the §4.1 detector; handoffs per task and hard blocks per task; link uptime
and reconnects per day; OPEN round-trip p50/p95 measured by the sandbox client; bytes per link
per day for the bandwidth cap; cloud-fallback activations. Success looks like a lower challenge
rate per browsing hour for the same bots on the same sites, with the handoff count falling in
step. Logs carry opaque ids only (invariant 3); the relay logs nothing per connection.

**Open decisions for the owner of the product:**

1. Where the relay runs (next to the API, in the GCP pilot, per region), and whether enterprises
   may point their desktops and sandboxes at a relay they host (the E2E layer makes that safe).
2. Default for "When your Mac is away": pause (recommended) or cloud fallback.
3. Grant scope: per bot (recommended, matches the local grant and the per-screen profile) or
   per owner with a per-bot exclusion list.
4. Whether to adopt the provider-level backstops (E2B BYOP once out of beta, Daytona
   `outboundProxyUrl` plus `domainAllowList`) and at what cost in shell egress.
5. The bandwidth cap default and whether to show usage in the panel.
6. Whether E2B's `europe-west1` / `asia-southeast1` and Daytona `eu` become the default for
   owners in those regions when egress is on (affects plan requirements).
7. Whether the timezone mirror (research doc §4.6) rides along with this grant or stays separate.
8. The exact copy: "Through your Mac" / "Browsing through your Mac" / "Your Mac is offline" are
   proposed; every word is UI.

## 8. Spike

Location: a throwaway prototype outside the repository, in the session scratchpad under
`egress-spike/` (`proto.mjs`, `ws-server.mjs`, `relay.mjs`, `desktop.mjs`, `policy.mjs`,
`test.mjs`, `README.md`, `results.json`). Node 24.18, built-ins only (`node:http`, `node:net`,
`node:crypto`, `node:dns`, `node:util`, the global `WebSocket` client), `curl` as the
browser stand-in. Not added to the repo and not meant to be.

What it is: topology (a) with the SOCKS5 endpoint on the relay (the provider-level BYOP shape,
which exercises RFC 1929 username/password selection of the owner's link) and a desktop that
dials out over WebSocket, proves itself with a HELLO frame, dials sites from "the Mac", and
resolves names there. The relay implements the RFC 6455 server side by hand (handshake, masked
frames, fragmentation, ping/pong, close). Streams are multiplexed with per-stream 256 KiB
windows in each direction.

What `node --test test.mjs` asserts, all offline, 13 passing and 1 skipped (an online
`https://example.com/` fetch behind `SPIKE_ONLINE=1`, not run so the check makes no external
calls):

- frames and SOCKS5 addresses round-trip and reject malformed input; the WebSocket endpoint
  unmasks client frames, reassembles fragments and answers pings;
- a GET through `curl --socks5-hostname` to `http://site.spike.invalid:<port>/hello` returns the
  site's body; the site saw the original `Host` header; the desktop reported the name as a name
  (`ATYP=3`) resolved from its own table; the relay's counters show one domain-typed CONNECT and
  zero IP-typed ones; and the site's peer port equals the desktop socket's local port, so the
  connection to the site was the desktop's, not the relay's. `.invalid` never resolves anywhere
  (RFC 6761), so success is proof that DNS happened on the desktop side;
- a 2 MiB POST echoes back byte-identical (windows exercised both ways); sixteen concurrent
  downloads of a 256 KiB body all verify and the link returns to zero streams;
- the proxy refuses an anonymous client and a wrong secret, and the site sees nothing;
- a closed port on the far side returns a SOCKS refusal within milliseconds, not a hang;
- a desktop without `--allow-private` refuses a loopback destination (reply `0x02`);
- stopping the desktop makes the next CONNECT fail (reply `0x03`), the site sees nothing, and a
  restarted desktop restores service; a second desktop connection for the same link replaces the
  first (GOAWAY to the old one);
- added latency over 30 alternating samples, two runs: direct p50 0.292 / 0.419 ms, p90
  0.388 / 0.495 ms; through the tunnel p50 1.001 / 1.357 ms, p90 1.239 / 1.558 ms; **added p50
  0.71 / 0.94 ms, p90 0.85 / 1.06 ms** (the test asserts under 50 ms).

Two bugs the test caught on the way, worth carrying into the real implementation: a WHATWG
`WebSocket.close(code)` from a client throws for any code outside 1000 and 3000–4999 (so a
shutdown path must use 1000), and link replacement must capture the old connection before
detaching it (the first version nulled the field, then dereferenced it, and took the relay down
when a desktop reconnected; the test's "replace" case exists because of it).

## Appendix A: the spike's protocol, exactly

**Link.** One WebSocket (`/desktop` on the relay's HTTP listener) per desktop. The relay never
puts credentials in URLs; the desktop proves the link with the first frame. Binary messages
only; one message is one frame. Frames larger than 5 + 65 536 bytes are dropped. The relay pings
every 15 s and closes a link silent for 45 s; the desktop reconnects after 0.5 s, doubling to
5 s.

**Frame.** `[type u8][stream u32 BE][payload]`. Stream 0 is the link; streams ≥1 are TCP
connections and are opened only by the relay (the desktop only answers), numbered from 1 per
link connection.

| Type | Name | Direction | Payload |
| --- | --- | --- | --- |
| 1 | HELLO | desktop → relay, stream 0 | JSON `{ "v": 1, "link": id, "secret": s }`; must be the first frame within 5 s or the relay closes with 1008 |
| 2 | WELCOME | relay → desktop, stream 0 | JSON `{ "v": 1, "maxStreams": 64 }` |
| 3 | OPEN | relay → desktop | the SOCKS5 address bytes exactly as received: `[ATYP][ADDR][PORT u16 BE]`, ATYP 1 = IPv4 (4 bytes), 3 = domain (`[len u8][name]`), 4 = IPv6 (16 bytes) |
| 4 | OPENED | desktop → relay | bound address in the same encoding (ATYP 1, `0.0.0.0`, the dialed socket's local port) |
| 5 | REFUSED | desktop → relay | `[code u8]`, a SOCKS5 reply code: 1 general, 2 not allowed by ruleset, 3 network unreachable, 4 host unreachable, 5 connection refused, 6 TTL expired, 7 command not supported, 8 address type not supported |
| 6 | DATA | both | bytes, at most 65 536 per frame; a larger TCP chunk is split |
| 7 | WINDOW | both | `[u32 BE]` bytes the receiver has handed to its socket (or seen drained), restoring the sender's credit |
| 8 | CLOSE | both | none; the sender has no more DATA (TCP FIN). A stream is forgotten when both sides have sent CLOSE |
| 9 | RESET | both | none; the stream is gone (TCP RST, error, or a frame for an unknown stream) |
| 10 | GOAWAY | relay → desktop, stream 0 | none; this link is being replaced by a newer connection for the same id |

**Flow control.** Each direction of each stream starts with 262 144 bytes of credit. A sender
decrements by each DATA payload and pauses its socket when credit ≤ 0; a receiver acknowledges
with WINDOW once `socket.write` accepted the bytes, or after `drain` when it did not. Credit may
overshoot by one chunk. With 64 streams this bounds in-flight bytes per link to 2 × 64 × 256 KiB,
so no link-level backpressure is needed in the spike.

**SOCKS5 on the relay (RFC 1928/1929).** Methods offered must include `0x02`
(username/password) or the relay answers `0xFF`. Username = link id, password = link secret,
compared in constant time over SHA-256 digests. Only CONNECT (`0x01`); BIND and UDP ASSOCIATE
get `0x07`. The relay never resolves: ATYP 3 names are forwarded as names. Replies use ATYP 1,
`0.0.0.0:0`. If the link has no desktop the reply is `0x03`; if the link is full, `0x01`; a
desktop that does not answer OPEN within 15 s yields `0x06` and a RESET.

**Desktop policy.** Port 0 refused (`0x02`). Names resolved from a static table (test only) or
the machine's resolver; the resolved address, and any IP literal, is refused with `0x02` when it
is loopback, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `100.64/10`, `0/8`, multicast,
`::1`, `::`, `fc00::/7`, `fe80::/10`, `ff00::/8`, or an IPv4-mapped form of those, unless
`--allow-private` (the test's loopback site). Dial timeout 10 s (`0x06`). Dial errors map to
SOCKS codes (`ECONNREFUSED` → 5, `EHOSTUNREACH`/`ENOTFOUND` → 4, `ENETUNREACH` → 3).

## Appendix B: limits of the spike, and what production changes

- **No encryption anywhere.** The spike runs on loopback. Production terminates the relay links
  with `wss://`, and runs the §3.3 TLS 1.3 tunnel with pinned fingerprints inside them, so the
  relay never parses the frames in Appendix A; they become the plaintext of that inner TLS
  session between the sandbox client and the desktop client.
- **The SOCKS5 endpoint sits on the relay.** That is the provider-level BYOP shape and it put
  the RFC 1929 credential on the wire in clear, which is acceptable only on loopback. Production
  moves the SOCKS5 listener into the sandbox (loopback, owned by `control.py`), and the sandbox
  client speaks the same link protocol as the desktop; the relay then only pairs two links by id.
- **Credentials are command-line arguments** (visible in `ps`). Production delivers them over
  the authenticated control channel and `MessagePortMain`, in memory only.
- **Static link table.** Production registers and revokes links from the API.
- **No bandwidth or connection-rate caps, no port allowlist, no byte counters for the UI.**
  Listed in §5; straightforward additions to the desktop's `dial`.
- **The desktop prints every dial as a JSON line** so the test can assert on it. A product
  build prints nothing: destinations are user content.
- **IPv6 literals are decoded to their long form and never re-encoded**; OPENED always reports
  `0.0.0.0`. Fine for the spike; a real bound-address report is optional anyway.
- **One relay process, in memory.** Production needs horizontal scale by link id (consistent
  hashing or a tiny directory) and health-based desktop reconnection; the protocol already
  survives it because a reconnecting link replaces the stale one.
- **Latency was measured on one machine.** It isolates software overhead (sub-millisecond) from
  the WAN RTTs that will dominate (§3.4); phase 1 must measure those from real regions.

## Appendix C: sources

- E2B BYOP: https://docs.e2b.dev/network/byop (fetched 2026-10-09)
- E2B egress IP ranges: https://docs.e2b.dev/faq/egress-ip-ranges (fetched 2026-10-09)
- Daytona network limits (outbound proxy, allow lists): https://www.daytona.io/docs/en/network-limits/ (fetched 2026-10-09)
- Daytona changelog introducing `outboundProxyUrl`: https://www.daytona.io/changelog/snapshot-operations-by-name-and-outbound-proxy
- Chromium proxy support (SOCKSv5 resolution, TCP only, bypass rules, failure modes): https://chromium.googlesource.com/chromium/src/+/HEAD/net/docs/proxy.md
- Electron `utilityProcess`: https://www.electronjs.org/docs/latest/api/utility-process
- RFC 1928 (SOCKS5), RFC 1929 (username/password), RFC 6455 (WebSocket), RFC 6761 (`.invalid`)
- Cloudflare clearance and challenge limitations, as cited in `docs/research/captcha-and-bot-detection.md` §1
- Repository: `packages/adapters/src/{e2b-computer,daytona-computer}.ts`,
  `infra/computer/{control.py,browser.py,start.sh,desktop/etc/chromium.d/90-hush}`,
  `apps/desktop/src/{main.ts,main-preload.cts}`, `apps/api/src/{app,router,runtime}.ts`,
  `packages/core/src/{computer,computer-control,local-grant,domain}.ts`
