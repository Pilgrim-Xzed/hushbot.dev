# Hush desktop

The Electron shell around the web app. `pnpm dev` runs it against the local development server.

## Releases

Every merge to `main` runs `.github/workflows/release.yml`, which publishes a release to the public
[Pilgrim-Xzed/Hushbot-releases](https://github.com/Pilgrim-Xzed/Hushbot-releases) repository:

- **Version:** the newest release there plus a patch (`0.1.4` → `0.1.5`). Run the workflow by hand
  (Actions → release → Run workflow, on `main`) to bump minor or major instead, or to name a
  version; it must be newer than the latest. The first release takes this package's `version`.
- **Build:** the universal DMG is built, signed, notarized and stapled with that version, which the
  workflow checks in the app's Info.plist.
- **Publish:** the DMG and its `.sha256` go into a draft release `vX.Y.Z`, which becomes public and
  *latest* only once complete. This repository is tagged `vX.Y.Z` at the released commit, and a
  commit is released once (merging something already released does nothing).

The permanent download link is `https://github.com/Pilgrim-Xzed/Hushbot-releases/releases/latest`.

## Development builds

Every push to `dev` runs `.github/workflows/desktop-mac.yml`: the same signed, notarized and stapled
DMG, versioned `<version>.<run number>` and kept as a workflow artifact for two days (each is about
230 MB). Both workflows build through `.github/workflows/desktop-build.yml`.

## What every build does

One universal (Apple silicon and Intel) DMG for macOS 13 or later. The app and the disk image are
each signed with the Developer ID certificate, notarized by Apple and stapled, so they open offline
without a Gatekeeper warning. The app opens the deployed web app
(`APP_HOSTNAME` from the `HUSH_DEPLOY_CONFIG` variable), written into its `package.json` as
`hushWebUrl` at packaging; `HUSH_WEB_URL` still overrides it.

The hardened runtime grants only `com.apple.security.cs.allow-jit` (`signing/entitlements.mac.plist`).
On-device dictation would also need `com.apple.security.device.audio-input` and a permission handler.

### Repository secrets

| Secret | What |
| --- | --- |
| `MAC_CERT_P12_BASE64` | Developer ID Application certificate and its private key, as a base64 `.p12` |
| `MAC_CERT_P12_PASSWORD` | The `.p12` password |
| `APPLE_API_KEY_P8_BASE64` | App Store Connect **Team** API key (Developer role), base64 `.p8` |
| `APPLE_API_KEY_ID` | That key's ID |
| `APPLE_API_ISSUER` | The team's issuer ID (Users and Access → Integrations) |

Releases also need `RELEASES_REPO_TOKEN`: a fine-grained personal access token with access to
**Pilgrim-Xzed/Hushbot-releases only** and the **Contents: Read and write** permission (this
repository's own token cannot write to another one). Each build fails at once if a secret it needs
is missing. No Apple ID password is involved.

### Rotating

- **Certificate:** create a Developer ID Application certificate (only the Account Holder can) from
  a new private key and CSR, export key and certificate as a `.p12` (with OpenSSL 3, add `-legacy`),
  then `gh secret set MAC_CERT_P12_BASE64` and `MAC_CERT_P12_PASSWORD`. Revoke the old one in
  Certificates, Identifiers & Profiles; notarized builds already shipped keep working.
- **API key:** generate a new Team key, set the three `APPLE_API_*` secrets, revoke the old key.

### Building locally

```bash
pnpm --filter @hush/desktop build
```

```bash
cd apps/desktop && CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --universal --publish never -c.mac.notarize=false -c.extraMetadata.hushWebUrl=https://app.example.com
```

That gives an unsigned DMG in `apps/desktop/release/` for checking the package; only CI signs.

### Cost

macOS runners bill about ten times Linux minutes. A run takes roughly 15–30 minutes, most of it
waiting for Apple's notary service twice (app, then DMG).
