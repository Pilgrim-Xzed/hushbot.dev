# Hush bot desktop

Curated by hand: one `## <version>` section per release, short plain lines. `scripts/changelog.mjs`
turns it into `dist/changelog.json` for "What's new", and a release fails when its section is
missing (`.github/workflows/release.yml`).

## 0.1.0

- The app is rebuilt on Solid and ships with the desktop app.
- Replies stream live, block by block.
- The desktop app updates itself.
