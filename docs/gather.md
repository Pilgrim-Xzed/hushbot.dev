# Gather

Gather is a shared audio room within a workspace channel. Every join, poll, signal, bot request,
and leave checks the current channel membership. Private channels use their exact membership
grants. Only opaque participant and membership IDs identify people; there are no profiles or
contact fields.

Joining explicitly enables the microphone. Mute disables the outgoing audio track; leaving,
changing channels, closing the view, or losing authorization releases the microphone and peer
connections. Hush does not record room audio or transcribe it. Audio travels over WebRTC between
participants, directly or through the operator's configured relay. Bots do not passively listen.

The owner can explicitly ask a selected channel bot a typed question. The question and the new
final answer are shared with participants who explicitly join the live room. Channel members
who have not joined can see its roster, but no questions or replies. Other members cannot run another owner's bot. Bot
requests use one separate Gather task conversation per root bot; every run starts without earlier
chat history, including earlier Gather requests. The owner can retain and inspect the normal chat
record of those typed requests and replies after the live room ends. Parent chat messages, working
narration, tool arguments and tool output are not copied into the room. Any information the owner
explicitly asks their bot to include in its final answer is shared.

Rooms support up to eight human connections and two bots. Polling refreshes a 45-second membership
lease. Leaving the last connection or expiry removes the live room, its replies and signaling.
Signaling descriptions and ICE candidates are bounded, transient process memory only; Hush never
persists or logs them. They necessarily carry WebRTC network routing information. Restarting the
API ends rooms. Run one API process for Gather: separate API processes do not share its ephemeral
room state. This does not alter durable chat, team, or channel storage.

## Self-hosted relay

No external STUN or TURN server is contacted by default. Direct connections work when participants'
networks can reach one another; remote networks may need an operator-owned TURN relay.

Configure coturn with REST authentication and a strong private shared secret, then set both API
environment variables locally (never commit the real values):

```sh
HUSH_GATHER_TURN_URL=turns:relay.example.test:5349?transport=tcp
HUSH_GATHER_TURN_SECRET=replace-with-a-generated-secret-of-at-least-32-characters
```

The coturn configuration must use the matching `static-auth-secret` and `use-auth-secret`, an
operator-owned realm, a valid TLS certificate for `turns:`, and reachable listening/relay ports.
Disable request/session logging on the relay to preserve the deployment's privacy policy.
See the [coturn server configuration reference](https://github.com/coturn/coturn/blob/master/README.turnserver)
for deployment-specific networking and authentication options.

The API issues 15-minute HMAC credentials after an authorized join and refreshes them through
successful room polls. Their username contains an expiry and an ephemeral participant ID. The
shared secret stays in the API composition layer; it is never sent to the browser, persisted by
Hush, or passed into core. There is no fallback relay. Browser microphone access requires a secure
origin (HTTPS, or localhost for development).
