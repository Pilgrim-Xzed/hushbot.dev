# Hush desktop

The Electron shell around the web app. `pnpm dev` runs it against the local development server;
packaged builds carry the web app and serve it themselves under the real app origin.

## What the shell does

- **Bundled renderer.** A packaged build serves `/`, `/index.html`, `/hush-appearance.js` and
  `/assets/*` from the copy of `apps/web/dist` inside the app (`dist/renderer`), under the app
  origin, through `protocol.handle` on the window session (`src/renderer-bundle.ts`,
  `src/renderer-policy.ts`). Any other navigation gets the page (the app routes by fragment);
  everything else, `POST /rpc`, the event stream, the computer frames and every other origin,
  passes through to the network with the session's cookies, so the API, the `__Host-` cookies and
  the request guard are untouched. The served page carries a strict CSP.
- **First paint.** The window is created hidden, painted on the `--paper` color of the theme the
  renderer last reported (`appearance.json` in the profile; the OS scheme before that), and shown
  on `ready-to-show` or after three seconds. That file holds `theme`, `textSize`, `mascot` and
  `autoUpdate` only, each as the renderer last reported it; a missing switch counts as on.
- **Permissions** are denied by default; the app origin may write the clipboard, show
  notifications and use the microphone.
- **Updates.** Release builds check the first-party feed `https://<app host>/desktop/updates/`
  (`latest-mac.yml`, then `Hush-<version>-universal.zip`) at start, every six hours or so, when
  the machine wakes, and from the menu; the download starts right after a positive check and the
  app asks to restart only once it is ready (`src/updater-controller.ts`, `src/updater.ts`).
  electron-updater logs nothing, sends a constant in place of its per-install staging id (checked
  on the wire against a local feed in `src/updater-config.test.ts`), never downgrades and never
  installs on its own. An install that stays silent for thirty seconds goes back to "ready" with
  the download kept; the quit stays flagged, since Squirrel may still finish. Development builds
  and anything not in an Applications folder have the updater off. The settings' auto-update
  switch stops and starts the background checks only; the menu and the settings' own button
  still check. A ready update carries the feed's release notes as at most five plain lines
  (`src/release-notes.ts`).
- **What's new.** After an update, the first launch returns the lines from `CHANGELOG.md` for the
  versions in between (at most five), once; `whats-new.json` in the profile remembers the last
  version seen.
- **Through your Mac.** Fresh desktop accounts initialize a workspace routing choice before the
  first bot is created. One shared outbound link to the Hush relay carries every current and
  future bot and subtask. Initialization preserves an explicit off setting, a connection assigned
  to another Mac, and older per-bot choices; changing those requires an explicit workspace switch.
  `device.json` in the profile holds this install's random id (`{"id": <uuid>}`), the only name
  the API has for the Mac. Main asks the API for its
  links (`computer.egressLink`, through the window session) at start, on wake, when the session
  cookie changes and when the web app switches a bot, and renews the thirty-minute credentials at
  two thirds of their life (`src/link-controller.ts`, `src/link-rpc.ts`). A utility process
  (`src/link-child.ts`: stdio ignored, no listening socket, no logs) dials the relay over TLS 1.3,
  checks the ALPN and pins the relay's certificate before sending anything, and dials each stream
  the relay opens from this Mac: ports 80 and 443 only, never loopback, the LAN, link-local, CGNAT,
  the Mac's own addresses or any network it is on (read from its interfaces on every check), or
  the relay itself, checked after resolution and again on the connected socket; names only a LAN
  knows (one label, `.local`, `.lan`, `.home.arpa`, `.internal`, `.localhost`) are never looked up,
  and a refused name reads as one that does not exist (`src/link-policy.ts`). Native connection
  attempts try checked public addresses from both IPv6 and IPv4 when available, so an unreachable
  address family does not stall the whole request. The same network checks apply to both attempts
  and the connected socket. Per link: at most 64
  streams, 20 new a second (bursts of 60), 4 name lookups at once, and 8 Mbit/s up the owner's
  uplink each way, to the relay and to sites (`src/link-limits.ts`). Sleep, quit and signing out
  close the links. While the selected Mac is offline, routed browser traffic pauses or fails
  closed; it never falls back to cloud egress. A link another Mac took over stays down here until
  the owner explicitly changes the workspace connection. The frame format and mux
  (`src/link-protocol.ts`) are a copy of the relay's in `apps/egress`, held to the same vectors.
- **The bridge.** The main window's preload exposes `window.hushDesktop` (`version`, `platform`,
  `updater.subscribe/check/install`, `egress.deviceId/subscribe/sync`, `whatsNew`, `reportTheme`,
  `setTextSize`, `setMascot`, `setAutoUpdate`); the web app reads it through
  `apps/web/src/lib/desktop.ts`. `setMascot` shows or destroys the pet window and `setAutoUpdate`
  starts or stops the background checks; both are booleans the shell keeps in `appearance.json`. `egress` carries this install's id
  and its links' state, `{status, bots}`: each bot this Mac carries by id (`connecting`,
  `connected`, `offline`, `replaced`), and `status`, the best of them or `off`; never a credential
  or the relay. Every IPC handler accepts only the main window's own top frame on the
  app origin; the pet's preload is separate and exposes `window.hushPet` only.

## Releases

Every push to `dev` that changes the app (`apps/desktop`, `apps/web`, `packages/contracts`, the
root `package.json`, lockfile, workspace or `tsconfig.base.json`) runs
`.github/workflows/desktop-mac.yml`, which publishes a release to the public
[Pilgrim-Xzed/Hushbot-releases](https://github.com/Pilgrim-Xzed/Hushbot-releases) repository.
Merging a pull request is a push; a change to the landing page, the API or the infrastructure alone
releases nothing, but a dependency change anywhere updates the shared lockfile and does.

- **Version and changelog:** a `## <version>` section added to `CHANGELOG.md` since the latest
  release names the version (several: the newest) and becomes the release body ("What's new") and
  the `releaseNotes` in `latest-mac.yml`. It must be newer than the latest release, or the run fails
  before building. Without one, the version is the latest plus a patch (`0.1.4` → `0.1.5`) and the
  release says only "Fixes and improvements.". Run the workflow by hand (Actions → desktop-mac → Run
  workflow, on `dev`) to bump minor or major instead, or to name a version. The first release takes
  this package's `version`.
- **Build:** the universal DMG and the universal update zip are built, signed, notarized and
  stapled with that version, which the workflow checks in the app's Info.plist, in the packaged
  `package.json` (`hushUpdateUrl`) and inside `app.asar` (`electron-updater`, the renderer, the
  changelog). The zip is unpacked and checked with `codesign`, `stapler` and `spctl` as the
  installer will see it.
- **Publish:** straight from the macOS runner (no workflow artifacts), the DMG and its `.sha256`,
  then the zip and its `.blockmap`, then `latest-mac.yml` go into a draft release `vX.Y.Z`, which
  becomes public and *latest* only once complete. The channel file goes up last, so an updater
  never reads a version whose zip is still uploading. This repository is tagged `vX.Y.Z` at the
  released commit, and a commit is released once and never one older than the latest release
  (rerunning an old run does nothing).
- **Store:** once the release is public, a Linux job copies its five files into the release
  store, the public bucket `infra/gcp/terraform/releases.tf` makes
  (`infra/gcp/scripts/release-store.sh`: downloaded from the release, checked file against file,
  versioned files first with a year of caching, the channel file last and never cached, and never
  over a newer release's). A release
  that predates the store, or whose copy failed, is copied by hand with the `release-store`
  workflow (Actions → release-store → Run workflow, on `dev`, with the version).
- **Feed:** the API serves `/desktop/updates/latest-mac.yml` and the zip from the store
  (`apps/api/src/desktop-updates.ts`), cookie-free and unlogged. The app never talks to the store
  or to GitHub itself.

The permanent download link is `https://<app host>/desktop/download/mac`: the API reads the
newest release's channel file and sends the browser to that version's DMG in the store, so the
landing page's button never changes and serves each release the moment it is copied there
(`apps/api/src/desktop-download.ts`; `/desktop/download/latest.json` says which version that is).
The bytes come from the store's own edge, not through the API. The release page itself is
`https://github.com/Pilgrim-Xzed/Hushbot-releases/releases/latest`.

## What every build does

One universal (Apple silicon and Intel) DMG for macOS 13 or later. The app and the disk image are
each signed with the Developer ID certificate, notarized by Apple and stapled, so they open offline
without a Gatekeeper warning. The app's origin is the deployed web app (`APP_HOSTNAME` from the
`HUSH_DEPLOY_CONFIG` variable), written into its `package.json` as `hushWebUrl` at packaging;
`HUSH_WEB_URL` still overrides it. It also gets `hushUpdateUrl`
(`https://<APP_HOSTNAME>/desktop/updates`). Both are baked with `-c.extraMetadata`; the
`publish.url` in `electron-builder.yml` is a placeholder the workflow replaces the same way.

The hardened runtime grants only `com.apple.security.cs.allow-jit` (`signing/entitlements.mac.plist`).
On-device dictation would also need `com.apple.security.device.audio-input`.

### Repository secrets

| Secret | What |
| --- | --- |
| `MAC_CERT_P12_BASE64` | Developer ID Application certificate and its private key, as a base64 `.p12` |
| `MAC_CERT_P12_PASSWORD` | The `.p12` password |
| `APPLE_API_KEY_P8_BASE64` | App Store Connect **Team** API key (Developer role), base64 `.p8` |
| `APPLE_API_KEY_ID` | That key's ID |
| `APPLE_API_ISSUER` | The team's issuer ID (Users and Access → Integrations) |

Publishing also needs `RELEASES_REPO_TOKEN`: a fine-grained personal access token with access to
**Pilgrim-Xzed/Hushbot-releases only** and the **Contents: Read and write** permission (this
repository's own token cannot write to another one). Each build fails at once if a secret it needs
is missing. No Apple ID password is involved.

Auto-update relies on Squirrel.Mac checking that the new bundle meets the running app's code-signing
designated requirement (team ID and bundle id): changing the Apple team would strand every
installed copy.

### Rotating

- **Certificate:** create a Developer ID Application certificate (only the Account Holder can) from
  a new private key and CSR, export key and certificate as a `.p12` (with OpenSSL 3, add `-legacy`),
  then `gh secret set MAC_CERT_P12_BASE64` and `MAC_CERT_P12_PASSWORD`. Revoke the old one in
  Certificates, Identifiers & Profiles; notarized builds already shipped keep working.
- **API key:** generate a new Team key, set the three `APPLE_API_*` secrets, revoke the old key.
- **Releases token:** generate a new fine-grained token (Hushbot-releases only, Contents: Read and
  write, a short expiry), `gh secret set RELEASES_REPO_TOKEN`, revoke the old one. It sits on the
  signing runner, so rotate it with the certificate and the API key after any suspected compromise.

### Building locally

```bash
pnpm --filter @hush/desktop build:renderer   # builds apps/web and copies it to dist/renderer
pnpm --filter @hush/desktop build            # tsc, tokens, changelog.json, and the renderer copy
```

`build` fails clearly when `apps/web/dist` is missing. `pnpm dev` builds the shell alone and opens
the development server on `127.0.0.1:5175`; with `HUSH_DESKTOP_BUNDLED=1` it serves `dist/renderer`
under that origin instead (run `build:renderer` first), which is how the bundled path is tried
without packaging.

```bash
cd apps/desktop && CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --universal --publish never \
  -c.mac.notarize=false -c.extraMetadata.hushWebUrl=https://app.example \
  -c.extraMetadata.hushUpdateUrl=https://app.example/desktop/updates -c.publish.url=https://app.example/desktop/updates
```

That gives an unsigned DMG, zip, blockmap and `latest-mac.yml` in `apps/desktop/release/` for
checking the package (`node scripts/check-asar.mjs release/mac-universal/Hush\ bot.app/Contents/Resources/app.asar node_modules/electron-updater/package.json`);
only CI signs. To try the updater against the package, serve a directory holding `latest-mac.yml`,
the zip and the blockmap of a *newer* version over https and bake its URL as `hushUpdateUrl`.

### Cost

macOS runners bill about ten times Linux minutes. A run takes roughly 15–30 minutes, most of it
waiting for Apple's notary service twice (app, then DMG).
