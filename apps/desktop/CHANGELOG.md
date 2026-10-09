# Hush bot desktop

Curated by hand: one `## <version>` section per release, short plain lines. `scripts/changelog.mjs`
turns it into `dist/changelog.json` for "What's new" and the release notes. A section added since
the latest release names the next version; without one, a release is the next patch and says only
"Fixes and improvements." (`.github/workflows/desktop-mac.yml`).

## 0.2.1

- Updates are checked hourly and when you come back to the app, so "Update ready" shows up soon after a release.
- Check for updates stays available after a check, and says why when this copy can't update.
- Hush bot offers to move itself to Applications, where it can update.
- Replies show only what your bot says; what it did stays under Chat options.

## 0.2.0

- Every bot is Confidential: a private model and its own screen on your shared cloud computer.
- The Hush assistant gets a computer like every other bot.
- A new bot starts in chat: name it, pick a look, and its first message saves it.
- Rename a bot by clicking its name in the chat header.

## 0.1.0

- The app is rebuilt on Solid and ships with the desktop app.
- Replies stream live, block by block.
- The desktop app updates itself.
