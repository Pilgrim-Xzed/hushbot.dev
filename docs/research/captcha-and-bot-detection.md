# Why hush's cloud bots hit Cloudflare challenges, and what to do about it

Research synthesis, 2026-10-09. Sources: Cloudflare docs and blog, OpenAI/xAI/Google/Anthropic/AWS
product documentation, the IETF `webbotauth` working group, vendor forums, and a read-only audit
of this repository. Every external claim carries a URL; claims marked *inferred* or *uncertain*
are ours and should be treated accordingly. A second pass on 2026-10-09 re-fetched the primary
sources behind the load-bearing claims; corrections and *unverified* markers from that pass are
inline, and the log is in the appendix.

Scope rule: this is architectural research for a legitimate, human-supervised product. It
contains no CAPTCHA-solving, fingerprint-spoofing or stealth guidance, and recommends none.
The industry answer to a challenge is identity plus human handoff, and that is the answer here.

## Summary

- **Nobody bypasses Cloudflare.** OpenAI (Operator, ChatGPT agent, Cloud browser, dots), xAI
  (Grok Bot), Anthropic (Claude in Chrome), Google (Gemini agent) and Amazon (Nova Act,
  AgentCore Browser) all document the same behaviour: the agent stops at a CAPTCHA or
  verification step and the human takes over in the same browser. Cloudflare's challenge
  platform states that automated browsers are not supported for solving challenges.
- **What the big vendors do differently from hush is identity and egress, not evasion.** OpenAI
  signs every request from its cloud browser (Web Bot Auth, RFC 9421) and is a Cloudflare
  Verified bot (Intermediary / Agent). xAI's computers use shared *static* egress ranges, keep a
  persistent profile, and let the owner route the computer's traffic through their own desktop.
- **hush's problem is mostly the network, then the profile, then the missing handoff.** The
  bot's Chromium is already an honest headed browser with OS-level input and no DevTools; it
  sits on ephemeral, shared Google Cloud IPs (E2B) or undocumented shared Daytona IPs, every
  machine looks identical, and nothing tells the model that a challenge is an `ask_owner`
  moment.
- **Being verified makes hush allowable, not exempt.** Since 2026-07-01 Cloudflare's
  Search/Agent/Training policies apply on all plans and, since 2026-09-15, new zones block
  Agent traffic on pages with ads by default. Some sites will say no; the product must make
  that legible instead of looking broken.

---

## 1. What is actually happening to hush's bots

The hush computer, as a website sees it: Debian bookworm's `chromium` package (current,
`154.x`), headed, on an Xvfb display, driven by `xdotool` (XTEST) so events are trusted OS
input, no `--remote-debugging-*`, no `--enable-automation`, no `--headless`, no CDP client
anywhere (`infra/computer/control.py`, `infra/computer/browser.py`,
`infra/computer/desktop/etc/chromium.d/90-hush`). That is the right shape. The causes below are
ranked by how much of the challenge rate they plausibly explain.

| Rank | Cause | Evidence in hush | Why Cloudflare cares | Confidence |
| --- | --- | --- | --- | --- |
| 1 | **Ephemeral, shared datacenter egress.** E2B sandboxes leave from "ephemeral public IPs" in Google Cloud ranges that "rotate over time", with "no dedicated or static egress IP addresses on any plan"; Daytona documents no egress IPs at all. | `packages/adapters/src/e2b-computer.ts` sets `allowPublicTraffic: false` (inbound only) and no `egressProxy`; `packages/adapters/src/daytona-computer.ts` sets no `outboundProxyUrl`. | IP and ASN context feed the ML bot score; the IP inherits whatever other tenants did; Cloudflare: "if you receive the Challenge from one IP and solve it using another IP, the solve is not valid" and you "may encounter a Challenge loop" ([How Challenges work, Limitations, 2026-07-06](https://developers.cloudflare.com/cloudflare-challenges/concepts/how-challenges-work/)); `__cf_bm` session smoothing and JA4 "signals" (per-fingerprint behaviour over the last hour, globally) are worse for Chromium-from-GCP than for the same Chromium on a consumer network. | High for the mechanism (vendor docs); the share of challenges it explains is inferred, not measured. |
| 2 | **Clearance does not survive the machine.** `cf_clearance` is "securely tied to the specific visitor and device", lives 30 min by default (owner-set, 15 to 45 recommended) and Precursor can shorten it; Turnstile Ephemeral IDs recognise a *device* for a few days. | Profiles persist (`--user-data-dir` per screen, E2B pause/resume, Daytona files survive), but a new sandbox or a rotated IP is a never-seen device. The cookie bridge (`infra/computer/cookies.py`, `desktop/extension`) copies all cookies between screens every 2 s, which for Cloudflare's device-bound cookies is at best useless and at worst a loop trigger. | A fresh client has no `cf_clearance`, no `__cf_bm`, and "will generally not have JavaScript Detections data" on the first request. | High. |
| 3 | **No challenge policy and no detector.** | `packages/core/src/instructions.ts:42` covers passwords, codes and payments; `ask_owner` (`packages/core/src/computer-tools.ts`) covers "sign-ins, passwords, verification codes, payments". Neither mentions CAPTCHAs or "Verify you are human". `grep -ri captcha packages apps/web` finds nothing. | The model decides on its own whether to attempt a challenge; attempts and retries from the same client are the session-long behaviour Precursor (rolling out to all customers since 2026-07-13) scores: over a session, human and bot patterns "diverge in ways that are difficult to fake". | High (repo). |
| 4 | **A monoculture that looks like one bot farm.** Three fonts with serif aliased to Inter (`infra/computer/Dockerfile`, `desktop/etc/fonts/local.conf`); software-rendered 1920x1200 at DPR 1.5; `LANG=C.UTF-8`, no `TZ` (UTC everywhere); forced dark mode; identical window geometry. | All in the image. | Cloudflare analysts watch for "a new, unique fingerprint [that] suddenly appears across many different sites" and block the signature "regardless of the thousands of different IP addresses it might use". Timezone/locale vs IP mismatch is cited by third parties as a risk signal (weight for Cloudflare specifically: uncertain). | Medium: these are true facts about the machine; the remedy is to be an ordinary desktop, not to pretend. |
| 5 | **Inhuman input shape.** `xdotool` pointer teleports to the target, keystrokes at `--delay 1`, wheel bursts at 1 ms (`control.py run_action`). | `INPUT_KEY_DELAY_MS = 1`, no interpolated moves. | Precursor captures "pointer movement, keyboard activity, focus changes, and visibility" across the session; Cloudflare says it can "Re-validate challenge clearance as behavior changes" and that a visitor's "effective Challenge clearance may be reduced or invalidated". | Medium; Precursor plan availability is in flux. |
| 6 | **Automation flags.** | None. `--no-sandbox --test-type` are not known to be page-visible (uncertain). | Cloudflare gives its own Browser Rendering a bot score of 1 regardless of realism; realism is not the exit. | High that there is nothing to fix here. |

Reconciling the one-sample comparison in `docs/research/grok-bot-desktop-audit.md` (hush hit a
verification page, Grok did not): the plausible differences are Grok's long-lived shared
profile that already held clearance for that site and Cursor's shared *static* egress ranges
versus E2B's rotating ones. Browser version is not a plausible difference: RuntimeWire measured
Grok's managed Chrome at 151 in 2026-08 while hush ships Chromium 154. Grok users report the
same Cloudflare and hCaptcha walls on other sites ([Cursor forum, 2026-08-12](https://forum.cursor.com/t/grok-bot-agent-computer-blocked-by-cloudflare-hcaptcha-on-suno-create-often-silent-fails/168082)).

Sources: [E2B egress FAQ](https://docs.e2b.dev/faq/egress-ip-ranges) · [E2B BYOP](https://docs.e2b.dev/network/byop) · [Daytona network limits](https://www.daytona.io/docs/en/network-limits/) · [Cloudflare bot detection engines (2026-05-05)](https://developers.cloudflare.com/bots/concepts/bot-detection-engines/) · [JavaScript Detections (2026-09-29)](https://developers.cloudflare.com/bots/additional-configurations/javascript-detections/) · [JA4 Signals (2024-08-12)](https://blog.cloudflare.com/ja4-signals/) · [Per-customer bot defenses (2025-09-23)](https://blog.cloudflare.com/per-customer-bot-defenses/) · [Clearance (2026-07-06)](https://developers.cloudflare.com/cloudflare-challenges/concepts/clearance/) · [Challenge Passage (2026-05-05)](https://developers.cloudflare.com/waf/tools/challenge-passage/) · [How Challenges work (2026-07-06)](https://developers.cloudflare.com/cloudflare-challenges/concepts/how-challenges-work/) · [Precursor blog (2026-07-13)](https://blog.cloudflare.com/introducing-precursor) · [Precursor changelog (2026-07-13)](https://developers.cloudflare.com/changelog/post/2026-07-13-precursor-session-based-detection/) · [Turnstile Ephemeral IDs](https://developers.cloudflare.com/turnstile/concepts/ephemeral-id/) · [Supported browsers for challenges (2026-08-18)](https://developers.cloudflare.com/cloudflare-challenges/reference/supported-browsers/) · [Signed agents (2025-08-28)](https://blog.cloudflare.com/signed-agents/)

### What Cloudflare keys on, in one paragraph

Cloudflare's engines page (2026-05-05) names four: heuristics against a fingerprint database,
JavaScript Detections, a supervised ML score (1 to 99) over headers, TLS/HTTP fingerprints
(JA3/JA4 plus JA4 signals, "computed based on the last hour of all traffic that Cloudflare sees
globally"), session characteristics and client-side browser signals, and a deprecated Anomaly
Detection engine. On top of these sits the session-long behavioural **Precursor** (2026-07),
which "extends the client-side detections offered by a Challenge" to the whole application
(*unverified* whether it formally replaces JavaScript Detections: neither page says so), and
network context including a named residential-proxy detection (ID 50331651, which sets the
score to 29). Verified bots are *authenticated* and "do not face challenges from our Bot
Management to identify as bots"; everyone else is scored. What a site owner has enabled (Bot Fight
Mode on Free, Super Bot Fight Mode on Pro+, Bot Management on Enterprise, the AI bot policies
on all plans, WAF rules, Under Attack mode) matters more than what the client does, and the
only layer a visitor can influence is the identity it presents.

---

## 2. How OpenAI and xAI handle it

### 2.1 OpenAI: Operator, ChatGPT agent, Cloud browser, dots

| Question | What is documented | Status |
| --- | --- | --- |
| CAPTCHA policy | Operator (2025-01-23): "trained to proactively ask the user to take over for tasks that require login, payment details, or when solving CAPTCHAs." Dots FAQ (2026): "You may need to provide an authentication code or take over to complete a security check." The ChatGPT agent help article pauses on sign-in ("will pause and prompt you to take control of the virtual browser"); the Cloud browser article adds "If ChatGPT gets stuck on a task, it will ask you to take over"; neither names CAPTCHA. | Documented (Operator, dots); inherited/inferred for agent and Cloud browser. |
| Refusal when asked | SPLX (2025-09-18) found the agent refuses CAPTCHAs citing policy, and that the refusal could be defeated by multi-turn context poisoning. Lesson: a model-only refusal is bypassable; enforce the handoff in the harness. | Secondary, single firm. |
| Takeover privacy | Operator: "When in takeover mode, Operator does not collect or screenshot information entered by the user." ChatGPT agent help: "While you control the browser, screenshots are not captured." Cloud browser help: "Credentials entered through the secure form go directly to the remote browser. The username and password entered there are not visible to the model." | Documented (three OpenAI pages). |
| Identity | Cloud browser "uses Web Bot Auth to sign outbound HTTP requests": `Signature`, `Signature-Input`, `Signature-Agent: "https://chatgpt.com"`; one Ed25519 key served at `https://chatgpt.com/.well-known/http-message-signatures-directory` (fetched 2026-10-09; expiry about a week out, so rotated routinely). Cloudflare Radar lists "ChatGPT agent" as Verified, access Intermediary, category Agent, user agent "Not available"; the OpenAI article gives the Cloudflare tag `chatgpt-agent` and detection ID 129220581 and says to create a WAF custom rule on "Bot Detection ID equals" that allows or skips it ("Cloudflare verifies request signatures automatically"). Akamai and HUMAN list it as "ChatGPT Agent"; Vercel as `chatgpt-operator`. | Documented (help article and Radar re-read 2026-10-09 through a reader proxy; both return 403 to plain fetchers). |
| User-Agent | Radar lists "Not available": the visual browser presents a normal Chrome UA; identification rests on the signature. | Documented absence; inferred UA. |
| Egress IPs | OpenAI's crawler page documents exactly four identities with IP JSON files (GPTBot, OAI-SearchBot, OAI-AdsBot, ChatGPT-User) and nothing for the agent or Cloud browser. Vercel, on Web Bot Auth in general: the signature "proves the authenticity of the traffic regardless of its network origin." | Documented absence. |
| Infrastructure | Operator: remote browser, screenshots, mouse/keyboard (CUA). Agent: "its own virtual computer" with "a visual browser", "a text-based browser" and "a terminal"; help article: "Cookies persist across sessions for convenience, just like a regular browser." Dots: "Each dot works on its own cloud computer"; safety post: "We also isolate users' cloud environments from one another and maintain the underlying Linux operating system and Chrome browser." | Documented. |
| Local fallback | Dots can "connect and use your laptop". That a dot falls back to the local browser *when its cloud browser is blocked* is reported by DataCamp and Composio, not found in OpenAI text. | Secondary, unverified. |
| Still blocked | "Using cloud browser" help article: "Some websites use security measures that restrict access from automated browser agents ... These restrictions are set by the website, not by ChatGPT ... open the page directly in your own browser." Community thread (2025-08-07 to 2025-12-02): "Verify you are human" loops on chatgpt.com, Shopify, Apollo.io, Zotero; the original poster says the check "returns to the 'Verify you are human'" even after human takeover. | Documented; user reports. |

Sources: [Introducing Operator](https://openai.com/index/introducing-operator/) · [ChatGPT agent help](https://help.openai.com/en/articles/11752874) · [Cloud browser allowlisting](https://help.openai.com/en/articles/11845367) · [Using cloud browser](https://help.openai.com/en/articles/20001280) · [Introducing dots (2026-09-29)](https://openai.com/index/introducing-dots/) · [Safety, security and privacy in dots](https://openai.com/index/how-we-build-safety-security-and-privacy-into-dots/) · [Dots FAQ](https://help.openai.com/en/articles/20001529) · [OpenAI crawlers](https://developers.openai.com/docs/gptbot) · [Radar: chatgpt-agent](https://radar.cloudflare.com/bots/directory/chatgpt-agent) · [Vercel changelog (2025-08-12)](https://vercel.com/changelog/vercels-bot-verification-now-supports-web-bot-auth) · [SPLX (2025-09-18)](https://splx.ai/blog/chatgpt-agent-solves-captcha) · [OpenAI community thread](https://community.openai.com/t/chatgpt-agent-not-passing-cloudflare-verification-for-chatgpt-com/1336765) · [DataCamp on dots](https://www.datacamp.com/blog/openai-dots)

### 2.2 xAI: Grok Bot

| Question | What is documented | Status |
| --- | --- | --- |
| CAPTCHA policy | "Take over for a sensitive step": passwords/passkeys, 2FA, "A CAPTCHA", payment or identity checks, "A site that explicitly requires a human". On re-verification "the Bot should pause and notify you rather than attempting to bypass the check." FAQ: "A site may still block automation, require a new login, present a CAPTCHA, or require human confirmation." | Documented (docs.x.ai, fetched 2026-10-09). |
| Profile | "Browser sessions persist"; cookies and sign-ins shared across all of an account's Bots on one machine. | Documented. |
| Egress | Private networks page: computers "reach the internet through shared static egress IP addresses" ("Cursor's shared static IP ranges"); "Dedicated per-customer egress IPs are not available." Security FAQ: "Current ranges are available from your account team"; "Some services flag datacenter IP addresses"; "Sign-in sessions inside the computer can drop when the computer is recreated." | Documented. |
| Owner-device routing | Settings > Computer > Network > "Route traffic through this computer": "The route uses the current device's network and IP address"; admins can disable team-wide. RuntimeWire (2026-08-27) reports the related "Route egress through this desktop" and "Import cookies from Chrome" tests, motivated by data-center traffic triggering "extra login checks" and sessions breaking "when the cloud computer's network address changes." | Documented (routing); secondary (tests). |
| Identity | UA suffix `GrokAgent/1.0 (u:<16 hex>)` where the hex is the first 16 hex characters of SHA-256 of the account JWT `sub` (RuntimeWire, 2026-08-12: one account, client 0.16.0, managed Chrome 151; a remote kill switch defaults to off, so the stamp stays on; cross-site correlation not tested). No Web Bot Auth directory at x.ai or docs.x.ai (both 404, re-checked 2026-10-09). Cloudflare (2025-09-24): "xAI's bot, grok, does not self-identify at all" (the post is about crawlers, not browser agents). | Secondary for the UA; absence documented; Radar listing unconfirmed (directory returned 403). |
| Field reality | Cursor forum, 2026-08-12 (replier speaks for the team but shows no staff badge): walls come from "the site's anti-bot layer reacting to the agent's cloud browser", "the clearance is tied to that session/network"; "Running the same task from your own signed-in browser avoids the wall entirely." Cursor staff, 2026-08-18: the computer "egresses from US cloud infrastructure and there's no region selection today"; Imperva hard-blocks are "a known limitation we're actively working to improve". | User reports; one confirmed staff reply. |

Sources: [Grok Bot: computer and apps](https://docs.x.ai/grok-bot/computer-and-apps) · [FAQ](https://docs.x.ai/grok-bot/faq) · [Private networks](https://docs.x.ai/grok-bot/private-networks) · [Security FAQ](https://docs.x.ai/grok-bot/security-faq) · [RuntimeWire 2026-08-12](https://runtimewire.com/article/scoop-spacexai-s-grok-bot-stamps-an-account-derived-id-into-browser-requests) · [RuntimeWire 2026-08-27](https://runtimewire.com/article/grok-bot-tests-chrome-cookie-imports-local-egress-routing) · [Cloudflare responsible AI bot principles (2025-09-24)](https://blog.cloudflare.com/building-a-better-internet-with-responsible-ai-bot-principles/) · [Cursor forum 2026-08-13](https://forum.cursor.com/t/grok-bot-computer-is-us-aws-only-nz-trade-sites-behind-imperva-hard-block-it/168271)

### 2.3 The rest of the industry, for pattern

| Product | Where it runs | Challenge policy | Identity |
| --- | --- | --- | --- |
| Anthropic Claude in Chrome / Claude Code `--chrome` | User's own Chrome (user's IP, profile, input) | Support article: Claude "is prohibited from" "Bypassing captchas"; Claude Code docs: "When Claude encounters a login page or CAPTCHA, it pauses and asks you to handle it manually." | n/a (user's browser). Anthropic publishes its crawler/fetcher IPs at `claude.com/crawling/bots.json` (corrected: the earlier draft said none); no Web Bot Auth mentioned on its crawler page and Anthropic is not in Cloudflare's signed-agent cohort. |
| Google Gemini agent / Google-Agent | Google infrastructure | Take over for sign-in, ToS, account creation, payments; CAPTCHA not named (*not re-verified* in the fact-check pass) | Published IP ranges (`user-triggered-agents.json`), rDNS, UA token; Google "is testing usage of the Web Bot Auth" draft, signing a subset of Google-Agent requests as `https://agent.bot.goog` (the doc shows the header as `g="https://agent.bot.goog"`, a dictionary form Cloudflare's reference says it does not accept) |
| Amazon AgentCore Browser | AWS | Human-in-the-loop UI takeover | "Reducing CAPTCHAs with Web Bot Auth" (preview); keys registered with Cloudflare, Akamai, HUMAN, DataDome, F5. Caveat: owners "may block ... regardless of cryptographic signatures." |
| Browserbase, Anchor Browser, Block Goose | Hosted browsers | Browserbase: "A valid signature doesn't grant access" | First Cloudflare signed-agent cohort (2025-08-28) with ChatGPT agent |
| Cloudflare Browser Rendering | Cloudflare | "is always given a bot score of 1 for our Bot Management customers"; now "will show up in this new signed agent category" (2025-08-28) | Signs every request unconditionally; `Signature`, `Signature-Input`, `Signature-Agent` are among headers that "cannot be removed or overridden" (2026-06-16) |

Pattern: products in the user's own browser inherit the human's network and simply pause.
Cloud-browser products either hand over to the human or, for those that invested, sign requests
and register as intermediaries. No first-party product documents solving a CAPTCHA for the user.

Sources: [Use Claude in Chrome safely](https://support.claude.com/en/articles/12902428-use-claude-in-chrome-safely) · [Claude Code Chrome docs](https://code.claude.com/docs/en/chrome) · [Google-Agent (2026-08-19)](https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent) · [Google Web Bot Auth](https://developers.google.com/crawling/docs/crawlers-fetchers/web-bot-auth) · [AWS AgentCore Web Bot Auth](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/browser-web-bot-auth.html) · [Browserbase identity](https://docs.browserbase.com/platform/identity/overview) · [Browser Rendering automatic headers](https://developers.cloudflare.com/browser-rendering/reference/automatic-request-headers/)

---

## 3. The sanctioned mechanisms available to hush

### 3.1 Web Bot Auth and Cloudflare Verified bots (Intermediary / Agent)

This is the mechanism every cloud-browser vendor above converges on. It identifies **hush the
operator**, never the owner, which is compatible with the privacy invariants; the IETF charter
puts "Authenticating the end user of a participating client or agent" explicitly out of scope.

Requirements (Cloudflare Verified Bots policy, updated 2026-10-08):

1. **Honest self-identification**: a Web Bot Auth signature, *or* a published IP list with a
   stable User-Agent, *or* reverse DNS. Cloudflare's 2025-07-01 blog (not the policy page): "Bots
   applying with well-formed Message Signatures will be prioritized, and approved more quickly!"
2. **Non-abusive behaviour**: obeys robots.txt and crawl directives, reasonable request rates,
   never observed "evading website owner preferences or attacking sites." Breaches that remove a
   service: "adding a set of IPs that are not solely used by Verified service", undisclosed IP
   blocks, traffic that does not match the disclosed purpose.
3. **Public documentation** of purpose and expected behaviour (the current page phrases this as
   a breach when "The disclosed purpose of the service does not reflect on the traffic"). Older
   guidance (the former `/bots/reference/verified-bots-policy` page now returns 404; its text
   survives only in search snippets and mirrors, treat as indicative) asked for >1,000
   requests/day across multiple domains; "A bot crawling one site is not valid."

Steps:

| Step | Detail |
| --- | --- |
| Key | Ed25519 only. `keyid` = base64url JWK thumbprint. Held by hush infrastructure, not by bots or owners. Rotate routinely (OpenAI's key expiry is about a week out). |
| Directory | Serve JWKS at `https://<hush-domain>/.well-known/http-message-signatures-directory`, `Content-Type: application/http-message-signatures-directory+json`, with its own `Signature`/`Signature-Input` (`tag=http-message-signatures-directory`). |
| Per-request headers | `Signature-Input` with `tag="web-bot-auth"`, `keyid`, `created`, short `expires` ("A minute is often sufficient"; Cloudflare does not check nonces), covering at least `@authority` and `signature-agent`; `Signature`; `Signature-Agent: "https://<hush-domain>"` (double-quoted). `@query-params`, `@status` and the `sf`/`bs`/`key`/`req`/`name` parameters are unsupported. |
| Test | `https://crawltest.com/cdn-cgi/web-bot-auth` returns 200 verified / 401 well-formed but unknown key / 400 malformed. |
| Register | Cloudflare dashboard > Manage Account > Configurations > Bot Submission Form, verification method "Request Signature", key directory URL under Validation Instructions; status under BotBase > Submission history. Cloudflare describes **Direct / Intermediary** as BotBase metadata and **Agent** as a behaviour classification; whether the form exposes them as fields is *unverified* (no public page shows the form). Also Akamai (form: "declare your agent identity, provide your User-Agent string and public key"), DataDome ("Use a dedicated UserAgent" plus one of Web Bot Auth, rDNS, static IP, IP list or private AS, then the Bot Authentication form), HUMAN/F5 by contact. |
| Standard | IETF `webbotauth` WG; `draft-ietf-webbotauth-httpsig-protocol-00` (2026-09-01, Standards Track, "RECOMMENDED that expiry be no more than 24 hours"). Still a draft; AWS warns "subject to change." |

What it buys: a deterministic identity that Cloudflare validates at the edge on all plans,
exposed to site owners as `cf.bot_management.verified_bot` / `signed_agent` and a detection ID
they can Skip in one rule, plus membership of the "Agent" class that owners allow or block with
a preset. What it does not buy: a pass on zones that block Agent traffic (default for new
ad-carrying zones since 2026-09-15), or on Free-plan Bot Fight Mode where verified status has
historically meant "excluded by default" but owners can change nothing else.

Where to sign is the real design decision for hush (see Open questions). A forward proxy cannot
add headers inside TLS, so "sign at the egress proxy" only works if that proxy terminates TLS
inside the sandbox with a locally trusted CA, or if signing happens in the browser. Cloudflare's
own Browser Rendering signs in the browser layer it controls; OpenAI and Browserbase describe
"infrastructure" signing without saying where.

Sources: [Verified bots policy (2026-10-08)](https://developers.cloudflare.com/bots/concepts/bot/verified-bots/policy/) · [Verified bots](https://developers.cloudflare.com/bots/concepts/bot/verified-bots/) · [Web Bot Auth reference (2026-10-08)](https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/) · [Web Bot Auth proposal (2025-05-15)](https://blog.cloudflare.com/web-bot-auth) · [Verified bots with cryptography (2025-07-01)](https://blog.cloudflare.com/verified-bots-with-cryptography) · [IETF webbotauth WG](https://datatracker.ietf.org/wg/webbotauth/about/) · [draft-ietf-webbotauth-httpsig-protocol](https://datatracker.ietf.org/doc/draft-ietf-webbotauth-httpsig-protocol/) · [Akamai registration](https://www.akamai.com/lp/bot-agent-registration) · [DataDome Bot Authentication (2026-06-16)](https://docs.datadome.co/docs/bot-authentication)

### 3.2 Published egress IP ranges

The second accepted identification method, and a prerequisite for enterprise customers who want
to allowlist hush on their own services (xAI's advice to its customers). It requires egress hush
owns: E2B offers "tunnel sandbox traffic through a proxy server you own" and a bring-your-own
SOCKS5 proxy (private beta, TCP only, "fails closed", DNS/QUIC not tunnelled); Daytona offers an
`outboundProxyUrl` "only at create time" (HTTP(S); Daytona "sets HTTP_PROXY (and HTTPS_PROXY)
inside the sandbox" and advises: "To prevent clients that do not respect HTTP_PROXY from
bypassing your upstream proxy, also configure Daytona's domainAllowList", so Chromium should
get `--proxy-server` explicitly and the allow list should be set). Publish the ranges at a well-known JSON URL like `openai.com/chatgpt-user.json` or
Google's `user-triggered-agents.json`, keep the set small and solely hush's, and never add
addresses shared with anything else.

### 3.3 robots.txt, crawl-delay and agent policies

Cloudflare's policy requires obeying robots.txt and crawl directives regardless of the
"user-triggered fetchers generally ignore robots.txt" position OpenAI, Google and Perplexity take
for their fetchers. For hush: honour `Disallow` and `crawl-delay` for anything a bot does
autonomously (scheduled runs, background work); for a live, owner-watched session the
user-directed exemption is defensible, but never loop on disallowed paths. Respect
`Content-Signal` / `Content-Usage` preferences by not retaining page content (hush does not
train; say so on the public bot page). When a zone's Agent policy or a `402` says no, that is an
outcome to report, not an error to retry.

Sources: [AI bot policies (2026-07-01)](https://developers.cloudflare.com/bots/additional-configurations/block-ai-bots/) · [AI traffic options changelog](https://developers.cloudflare.com/changelog/post/2026-07-01-ai-traffic-options/) · [Your site, your rules (2026-07-01)](https://blog.cloudflare.com/content-independence-day-ai-options/) · [AI Crawl Control](https://developers.cloudflare.com/ai-crawl-control/) · [Content Signals Policy (2025-09-24)](https://www.cloudflare.com/press/press-releases/2025/cloudflare-gives-creators-new-tool-to-control-use-of-their-content/)

---

## 4. Recommendations for hush, ranked

Impact is the expected effect on false-positive challenges and on owner experience; effort is
engineering cost. Privacy notes refer to the invariants in `AGENTS.md`.

| # | Recommendation | Impact | Effort | Components |
| --- | --- | --- | --- | --- |
| 1 | Challenge = stop and hand off: policy, detector, copy | High (removes the worst failure mode now) | Low to medium | `packages/core/src/instructions.ts`, `computer-tools.ts`, `executor.ts`, `infra/computer/control.py`, `desktop/extension`, `apps/web/src/ComputerPanel.tsx` |
| 2 | Owner-device egress as an opt-in | High | High | `apps/desktop`, `apps/api`, `packages/adapters/src/{e2b,daytona}-computer.ts`, `90-hush` |
| 3 | hush-owned static egress with published ranges | High for loops and reputation; medium for challenge rate | Medium to high | `infra/gcp` or equivalent, the two cloud adapters, `apps/site` |
| 4 | Persistent profiles; stop bridging Cloudflare cookies | Medium | Low | `infra/computer/cookies.py`, `browser.py`, provider lifecycle code |
| 5 | Web Bot Auth and registration as Intermediary / Agent | Medium now, rising as Agent presets spread | High | New signing component, `apps/site` well-known route and `/bot` page, operations |
| 6 | Be an ordinary desktop: fonts, timezone, no automation tells | Low to medium | Low | `infra/computer/Dockerfile`, `desktop/etc/fonts/local.conf`, `start.sh` |
| 7 | Pacing and behaviour hygiene | Low to medium | Low | `control.py`, executor loop, scheduled runs |
| 8 | Public policy page and honest UI copy | Enables 5; medium for trust | Low | `apps/site`, `apps/web` |

### 4.1 Treat a challenge as a stop-and-handoff (do first)

The handoff mechanics already exist and are correct: `ask_owner` boots the machine and calls
`requestOwner`; while the owner holds the surface every bot action stops and late screenshots
are discarded ("Never return those late pixels ... to the model", `executor.ts`
`acceptComputerResult`); `HANDOFF_TIMEOUT_MS` and `OWNER_IDLE_RETURN_MS` are 10 min
(`computer-control.ts`); after hand-back the bot is forced to re-observe. What is missing:

1. **Policy text.** Extend `instructions.ts:42` and the `ask_owner` description in
   `computer-tools.ts`: a CAPTCHA, "Verify you are human", Turnstile, managed challenge or
   "this site blocks automation" page is a human-only step. Never attempt it, never retry or
   work around it; call `ask_owner` with the host and a short reason, and if the owner does not
   come, stop that task. This mirrors xAI's "pause and notify rather than attempting to bypass"
   and Anthropic's "prohibited: bypassing captchas", and removes the model-pressure failure
   SPLX demonstrated.
2. **Detector in the harness, not only in the model.** Two cheap, layered signals:
   the active window title from `xdotool getactivewindow getwindowname` in `control.py
   handle_observe` (Cloudflare's interstitial is commonly titled "Just a moment..." and its
   block page "Attention Required! | Cloudflare"; these titles are observed in the wild, not
   documented by Cloudflare, so treat them as a heuristic), carried as an optional
   `window.title` through `ObserveResponseSchema`
   (`packages/adapters/src/computer-control-client.ts`) and `ComputerScreenshot`
   (`packages/core/src/computer.ts`); and, from the existing MV3 extension with non-blocking
   `webRequest`, the documented `cf-mitigated` response header "present and set to `challenge`"
   ("`challenge` is the only valid value", [Detect a Challenge Page response, 2026-05-05](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response))
   on main-frame navigations, relayed over the native-messaging socket the cookie bridge
   already uses. Also match Turnstile/hCaptcha/reCAPTCHA frames (`challenges.cloudflare.com`,
   `hcaptcha.com`, `google.com/recaptcha`) when the extension sees them.
3. **Executor hook.** In `acceptComputerResult` or `observeComputer`, when a challenge is
   detected, append a text part telling the model this is a human-verification page and to
   call `ask_owner`; for interactive runs optionally call `deps.control.requestOwner` directly
   with a fixed reason so the owner is summoned without a model turn. For scheduled runs
   (refused at `executor.ts` today) end the step with a clear, surfaced failure.
4. **Distinguish challenge from hard block.** A Cloudflare 1006/1007 or Imperva "Error 16" is
   an IP-reputation block that a takeover will not clear; offer owner-device egress or "do this
   step in your own browser" (what Cursor staff and OpenAI's help centre both advise) instead
   of a handoff. Cap handoffs per task and surface "this site keeps challenging the cloud
   computer".
5. **Copy** (minimal, per the UI rules): request card "Needs you: verification on
   `<host>`"; hard block "This site does not allow automated browsers. Take over, route through
   your Mac, or open it in your own browser." Raise a desktop notification for the
   `computer.control` event so a challenge during a long task does not wait out the timeout.
6. **After hand-back**, re-observe before continuing and verify the page actually loaded (the
   Suno "silent fail" case). The solve must happen on the same Chromium, profile and IP as the
   challenge; the takeover path already drives the bot's own browser through `/v1/act`.

Privacy: a window title and URL are user content. They may reach the model and the owner's UI
and **must never be logged** (invariant 3); the detector should log at most an opaque "challenge
detected" event with the bot id. Screenshot capture is already suspended during takeover, which
keeps whatever the owner types out of the model and the logs; keep it that way.

### 4.2 Owner-device egress as an opt-in (the consent-clean residential IP)

This is what xAI ships ("The route uses the current device's network and IP address") and what
dots approximate by connecting to the laptop. The owner's Mac already runs the desktop app with
an authenticated connection to the API; a SOCKS5/HTTP relay there, reached from the sandbox via
E2B `network.egressProxy` (BYOP, private beta, TCP only, so pair with Chromium `--proxy-server`
and accept no QUIC) or Daytona `outboundProxyUrl`, gives each Cloud machine the owner's own IP
and geography. It is also the direction that matches the product's story: the bot's traffic
appears to come from its owner, not from a shared pool.

Design constraints: off by default, per bot, revocable, visible in the computer panel ("Sites
will see your Mac's IP"); enterprise/admin disable; the relay must be reachable from the
vendor's network, so the desktop app needs an outbound tunnel to the API or a per-owner relay;
owner must be online; adds RTT. Fall back to the cloud egress with a visible state change when
the Mac is away, never silently.

Privacy: keep hush's servers out of the data path (end-to-end between sandbox and desktop app)
so no owner IP is ever observed or stored (invariant 1: no IP columns). The `container` type
(`packages/adapters/src/docker-computer.ts`) already has this egress class on the owner's host
with no new code; recommend it for browsing-heavy bots in the product guidance, and finish the
real `host` ("local") backend (`apps/api/src/runtime.ts` currently throws "not available yet").

### 4.3 hush-owned static egress with published ranges

For owners who are offline, and for building a reputation at all, route cloud sandboxes through
a small set of hush-operated egress addresses (the GCP pilot in `infra/gcp` could host it; E2B
BYOP or the documented proxy tunnel; Daytona outbound proxy). Publish the ranges at a well-known
JSON URL on `apps/site`, add reverse DNS, keep the set solely hush's. This stops hush inheriting
other tenants' reputation, keeps `cf_clearance` valid across sandbox churn (the IP no longer
changes under the cookie), and satisfies Cloudflare's "published IP list with a stable
user-agent" identification route even before Web Bot Auth. Expect fewer, not zero, challenges:
it is still a datacenter IP. One IP per deployment is the minimum; one per owner would be better
for reputation isolation but costs more and is not required.

Privacy: the egress sees destination hosts only, inside the infrastructure hush already runs;
log nothing per request.

### 4.4 Persistent profiles, and stop bridging Cloudflare's cookies

Profiles already persist per screen and survive E2B pause/resume and Daytona stop/archive; keep
that, and make sure image upgrades snapshot the whole `--user-data-dir`, not just cookies, so
`cf_clearance`, `__cf_bm`, localStorage and history survive within their natural lifetimes on
the same device identity. Change the cookie bridge (`infra/computer/cookies.py`) to **exclude**
`cf_clearance`, `__cf_bm` and `cf_chl_*`: they are device-bound, copying them between screens is
at best ineffective and at worst produces the challenge loop Cloudflare documents. Give owners a
"clear site sessions" control (OpenAI's pattern) instead of a whole-profile reset.

### 4.5 Web Bot Auth and registration as an Intermediary / Agent operator

Follow §3.1. Decisions hush needs to make:

- **Signing location.** Candidates: (a) the hush extension, force-installed via policy so it can
  use blocking `webRequest` to add `Signature*` headers computed in the extension (Ed25519 in
  WebCrypto availability in the shipped Chromium: uncertain, verify); (b) a TLS-terminating
  proxy inside the sandbox with a locally trusted CA (sees plaintext inside the owner's own
  machine, breaks pinning, heavy); (c) a Chromium build or launch-level hook. Cloudflare's
  Browser Rendering model (platform signs unconditionally, headers "cannot be removed or
  overridden") is the reference. A plain SOCKS/HTTP egress proxy cannot do it.
- **Stable UA token**, optional with Web Bot Auth but useful for other WAFs and owner logs:
  something like `Hush/<version> (+https://<hush-domain>/bot)` appended to the real Chromium
  UA, in the style of `Google-Agent`. Do **not** copy Grok's per-account hash; it is a cross-site
  recognition key and violates the opaque-ids-only stance.
- **Decline the `Forwarded` end-user header experiment** publicly. The signature identifies hush
  as operator; nothing per owner or per bot goes on the wire until the IETF design settles, and
  then only as opaque, unlinkable ids if at all.
- **Behaviour obligations** come with listing: stop when blocked, no retries through other
  identities, reasonable rates, robots for autonomous work. Expect reviewers to want measurable
  traffic across many zones, so this lands after 4.3 produces stable egress.

### 4.6 Be an ordinary Debian desktop

Install the standard font set (`fonts-dejavu`, `fonts-liberation`, `fonts-noto-core`) alongside
Inter and drop the serif-to-Inter alias so the browser has a real serif. Set the sandbox
timezone to the egress region's (E2B's GCP region, Daytona `us`/`eu`) so the clock matches the
IP without touching the owner; with owner-device egress, mirror the owner's locale and timezone
into that bot's profile only if the owner opts in (it is a coarse location signal). Keep
everything else: headed Chromium, no CDP, no DevTools-based "browser tools" for speed (the
design note in `browser.py` and the 2026-10-07 Google sign-in verification are the reason),
no UA or Canvas/WebGL-modifying extensions ("Cloudflare Challenges cannot support the
following: Browser extensions that modify the browser's `User-Agent` value or Web APIs such as
`Canvas` and `WebGL`", [How Challenges work, 2026-07-06](https://developers.cloudflare.com/cloudflare-challenges/concepts/how-challenges-work/)). Nothing here pretends to be another OS; it just stops every machine looking like
the same three-font kiosk.

### 4.7 Pacing and behaviour hygiene

Per-origin concurrency of 1 for autonomous bots, backoff on 429 and `cf-mitigated`, no parallel
prefetching of one site, and care with several bots sharing one machine and IP (that is a
scraper's shape). On input: scroll targets into view instead of clicking off-screen
coordinates, interpolate pointer moves before a click, and wait for pages to settle. This is
driving the browser the way the owner would during a takeover and improves what the owner
watches on screen; it is not an attempt to impersonate a human, and the agent should be
allowed to look like a well-behaved agent.

### 4.8 Public policy page and honest copy

A `/bot` page on `apps/site`: operator, purpose ("user-directed agent; one action per owner
request"), contact, egress ranges, how to block, robots handling, and the statement "hush never
solves CAPTCHAs or evades bot detection; challenges are handed to the owner." This is both the
right stance and a registration asset. In the app, say what OpenAI's help centre says: blocked
sites are the site's decision.

---

## 5. What hush should not do

| Do not | Why |
| --- | --- |
| Integrate CAPTCHA-solving services or let the model attempt a challenge "if the owner insists" | Cloudflare's platform does not support automated solving; every first-party vendor prohibits it; SPLX showed model-level refusals are the weak point, so the harness must enforce the stop. It also moves third-party human labour into the owner's session, against the no-third-party-calls invariant. |
| Spoof or randomise UA, fingerprints, `navigator.webdriver`, Canvas/WebGL | It breaches the honesty bar every verified-bot policy sets, creates the "new, unique fingerprint across many sites" pattern Cloudflare signature-blocks, and breaks challenges outright (Cloudflare Challenges "cannot support" extensions that modify `User-Agent`, `Canvas` or `WebGL`). |
| Residential or rotating proxy pools | Explicitly detected (ID 50331651 forces score 29); the supply chain is largely non-consensual (911 S5, IPIDEA); undisclosable and shared, so it is a listed breach; it is the exact pattern that got Perplexity de-listed (2025-08-04). Owner-device egress gives the same residential IP with genuine consent. |
| Rotate IP, UA or ASN after a block | The Perplexity pattern; de-listing and managed-rule blocks on all plans follow. |
| Copy Cloudflare clearance cookies across machines or screens | Device-bound; produces the documented loop. |
| Put owner or bot identifiers in `Forwarded` or the UA (Grok's `u:<hash>`) | Cross-site correlation key; violates invariants 1 and 3. |
| Attach CDP/remote debugging to the cloud browser for convenience | Sets `navigator.webdriver`, breaks Google sign-in (verified 2026-10-07), and is a documented detection surface. |

Sources: [Residential proxy detection ID](https://developers.cloudflare.com/bots/additional-configurations/detection-ids/additional-detections/) · [Perplexity stealth crawlers (2025-08-04)](https://blog.cloudflare.com/perplexity-is-using-stealth-undeclared-crawlers-to-evade-website-no-crawl-directives/) · [911 S5 takedown (2024-05)](https://thehackernews.com/2024/05/us-dismantles-worlds-largest-911-s5.html) · [IPIDEA disruption (2026-01-29)](https://www.helpnetsecurity.com/2026/01/29/ipidea-proxy-network-disrupted/) · [Anthropic crawler FAQ](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler)

---

## 6. Open questions

1. **Where can hush sign?** Whether the policy-installed MV3 extension can add per-request
   `Signature*` headers (blocking `webRequest` for force-installed extensions; Ed25519 in
   WebCrypto in the shipped Chromium) versus an in-sandbox TLS-terminating proxy. Needs a
   prototype against `crawltest.com`.
2. **Does an E2B pause/resume keep the egress IP?** Docs only say IPs rotate over time. This
   decides how much 4.3 alone fixes.
3. **Daytona's cloud provider and egress ranges** are undocumented; ask the vendor.
4. **Exact `cf_clearance` binding** (IP, UA, TLS fingerprint) is not published by Cloudflare;
   community and Cursor staff say "can be" network-bound.
5. **Precursor availability by plan** is in flux. Blog (2026-07-13): "an optional complement to
   Turnstile — both are features of our Enterprise Bot Management" and "free to use until our GA
   release later this year"; changelog (same day): "rolling out to all customers starting
   today", no plan named. Both re-read 2026-10-09; they do not reconcile.
6. **Does Cloudflare still require a traffic minimum** for listing? The former policy page said
   >1,000 requests/day across multiple domains; it now returns 404 and the 2026-10-08 policy
   page states no number, only "reasonable request rates".
7. **Do dots sign with Web Bot Auth, and does Grok's browser?** Not documented either way;
   the ChatGPT cloud browser does, Grok has no key directory at x.ai.
8. **Is the dots blocked-to-local-browser fallback real?** Reported by DataCamp and Composio
   only.
9. **Are `--no-sandbox` / `--test-type` page-visible** in current Chromium, and what WebGL
   renderer string does an E2B/Daytona sandbox report? Needs a running machine.
10. **Cloudflare's end-of-2026 per-bot mitigations** (queuing for legitimate agents, randomised
    actions, AI Labyrinth modes) and the `Forwarded` transitive-trust experiment may change the
    calculus for Intermediary agents; watch the Bots changelog and the IETF WG.

---

## Related documents

- `docs/research/agent-computer-interface.md` (the computer surface blueprint)
- `docs/research/grok-bot-desktop-audit.md` (the same-site comparison referenced in §1)
- Supporting research notes (Cloudflare mechanics, OpenAI products, Grok and industry, the
  hush stack audit, industry practice) were produced in a scratch workspace on 2026-10-09 and
  are summarised here rather than committed.

## Appendix: fact-check log (2026-10-09)

Primary sources re-fetched and compared against the text above. "Confirmed" means the quoted
wording and date were found on the cited page.

| Claim | Result |
| --- | --- |
| Cloudflare signed-agent cohort of 2025-08-28 is ChatGPT agent, Block Goose, Browserbase, Anchor Browser; Browser Rendering scored 1 | Confirmed. Anthropic is not named anywhere in the post. |
| ChatGPT agent / Cloud browser signs with Web Bot Auth; `Signature-Agent: "https://chatgpt.com"`; one Ed25519 key; Radar: Verified, Intermediary, Agent, UA "Not available"; tag `chatgpt-agent`, detection ID 129220581 | Confirmed. Directory fetched directly (key `exp` 2026-10-16); help article and Radar read through a reader proxy because both 403 plain fetchers. Tag and ID come from the OpenAI article, not the Radar page. |
| OpenAI CAPTCHA policy: Operator "or when solving CAPTCHAs"; dots "take over to complete a security check"; agent/Cloud browser pause on sign-in or when "stuck" | Confirmed; attribution of "stuck" corrected to the Cloud browser article. The agent intro and help pages never name CAPTCHA. |
| "Credentials go directly to the remote browser / not visible to the model" | Confirmed, but it is the Cloud browser article, not Operator; corrected. |
| "Each dot has its own cloud computer"; Linux + Chrome; cookies persist | Corrected wording ("works on its own cloud computer"); Linux/Chrome sentence is in the dots safety post; "Cookies persist across sessions" is from the ChatGPT agent help article, not dots. |
| dots fall back to the local browser when blocked | DataCamp (2026-09-29) does say so; no OpenAI text found. Remains *unverified*. |
| `cf_clearance` "securely tied to the specific visitor and device"; 30 min default, 15 to 45 recommended; IP-mismatch solve "not valid" | Confirmed. The IP sentence lives on "How Challenges work" (Limitations), not the Clearance page; citation added. Cloudflare does not publish the exact binding signals. |
| Residential proxy detection ID 50331651 sets score 29 | Confirmed (2026-04-15). |
| Precursor quotes and availability | Signals quote confirmed; "non-human patterns across a session" was not on the page and was replaced; "replaces JavaScript Detections" is unsupported and now marked *unverified*. |
| E2B egress: ephemeral, rotating, GCP ranges, no static on any plan; BYOP private beta, SOCKS5, TCP only, fails closed | Confirmed. |
| Daytona `outboundProxyUrl` only at create time; `HTTP_PROXY` set; bypass warning | Confirmed; the quote was paraphrased and has been replaced with Daytona's wording. No egress IP documentation exists. |
| xAI Grok Bot: CAPTCHA takeover list; "pause and notify you rather than attempting to bypass"; shared static egress; no dedicated IPs; owner-device routing; admin disable | Confirmed across computer-and-apps, FAQ, private-networks and security-faq. Added the security FAQ's "sessions can drop when the computer is recreated". |
| Grok UA `GrokAgent/1.0 (u:<hash>)` | Confirmed as RuntimeWire's single-account finding; details (Chrome 151, kill switch) added. No x.ai key directory (404). |
| Cursor forum "staff" replies | 2026-08-12 replier shows no staff badge; 2026-08-18 reply (Colin) is staff. Wording corrected. |
| Verified bots policy (2026-10-08): identification, behaviour, breaches; "prioritized, approved more quickly" | Requirements confirmed. The "prioritized" sentence is from the 2025-07-01 blog, not the policy page; corrected. No traffic minimum on the current page; the old page is now 404. |
| Web Bot Auth reference (2026-10-08): Ed25519 only, thumbprint keyid, directory content type, `expires` "A minute is often sufficient", no nonce validation, unsupported components, crawltest responses, form path "Request Signature" | Confirmed. Form fields "Intermediary"/"Agent" are not documented; marked *unverified*. |
| AI bot policies on all plans since 2026-07-01; new zones block Agent on ad pages from 2026-09-15 | Confirmed (blog and changelog, both 2026-07-01). |
| Supported browsers: "Automated browsers are not supported for solving production challenges" | Confirmed (2026-08-18). The "cannot support" list for UA/Canvas/WebGL extensions is on "How Challenges work", not this page; citation corrected. |
| IETF `webbotauth`: end-user authentication out of scope; draft -00 of 2026-09-01, Standards Track, expiry "no more than 24 hours" | Confirmed. |
| Anthropic: "Bypassing captchas" prohibited; Claude Code pauses on CAPTCHA; publishes no IP ranges | First two confirmed. Third refuted: Anthropic publishes `claude.com/crawling/bots.json`; corrected. |
| Google: Web Bot Auth as `https://agent.bot.goog`; `user-triggered-agents.json` | Confirmed ("is testing"); header shown as `g="..."`, noted. |
| AWS AgentCore: preview; Cloudflare, HUMAN, Akamai, DataDome, F5; owners may block "regardless of cryptographic signatures" | Confirmed. |
| Browserbase "A valid signature doesn't grant access" | Confirmed (full sentence adds "or sign your agent into a user account"). |
| Perplexity de-listed 2025-08-04 for rotating IPs/ASNs/UAs | Confirmed. |
| SPLX 2025-09-18: refusal then multi-turn context poisoning | Confirmed. |
| OpenAI community thread dates and sites | Confirmed (2025-08-07 to 2025-12-02; chatgpt.com, Shopify, Apollo.io, Zotero). |
