hush — HTML design system, v1.0

Open index.html or serve this folder with any static HTTP server.
The site has no third-party runtime dependencies and makes no AI API calls.
Run python3 package-assets.py to rebuild the brand, bot-family, and complete HTML kits.
The packager uses an explicit public-file list and stable ZIP metadata. It
rebuilds every nested archive from source and excludes temporary files,
exploration images, build directories, and the complete archive itself.
Both kits include the native desktop icons and Quiet Fold's generation notes.

Contents
- tokens.css: semantic colors, typography, spacing, radius, and motion tokens.
- system.css: shared responsive component and pattern styles.
- app.js: navigation, search, theme, language, dialogs, and overview.
- patterns.js: interactive HTML specimens and scripted AI workspace.
- brand.js: hush Quiet Fold logo and app-icon guidelines.
- bots.js: character gallery, eight profile variants, and session-local bot studio.
- activity.js: HUSH working-state animation and motion preview.
- assets/brand: SVG wordmarks and icon; PNG sizes 16–1024.
- assets/hush*: original HUSH character artwork and animation.

English and Arabic; light and dark themes.
Theme, language, and animation preferences use browser localStorage.
Prompts, selected file names, example permissions, and drafts stay in page
memory. The file picker reads only the chosen file name; no file upload occurs.
Responses are prepared examples, not live model output.

The mascot and its animated privacy jokes are visual metaphors, not evidence
of security controls. Production integrations need actual authorization,
response validation, source mapping, cancellation, and data-handling controls.

Brand font stack:
ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace.
SVG wordmark lettering follows installed system fonts. No font is bundled.
Quiet Fold uses two asymmetrical curved ribbons and a narrow diagonal
negative-space seam, suggesting a private conversation and a subtle h.
The monochrome mark is hand-tuned SVG geometry developed from built-in
image-generation explorations. The product wordmark is lowercase hush.

Built from the user's HUSH concept and generated artwork. The HUSH bot
mascot and its companion characters remain separate from the product mark.

Bot family: HUSH, LENS, SCOUT, PATCH. Each has confidential/open art.
These profiles are visual examples, not enforced security presets.
Only HUSH confidential has the full animated working loop; the other
identities currently use still-frame character references.
Bot creation, edits, and selection stay in page memory and reset on reload.
