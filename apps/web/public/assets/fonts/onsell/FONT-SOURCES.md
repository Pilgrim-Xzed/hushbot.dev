# OnSell typography sources

These files are served locally by OnSell. The application does not load the Google Fonts stylesheet at runtime.

## Inter: English display and interface

- Local file: `inter-latin-v20.woff2` (73,016 bytes).
- CSS family alias: `OnSell Inter`.
- Verified variable axes: `wght` 100–900; `opsz` 14–32.
- Official binary: [Google Fonts WOFF2](https://fonts.gstatic.com/s/inter/v20/UcCo3FwrK3iLTcviYwYZ8UA3.woff2).
- Official license: [google/fonts OFL](https://raw.githubusercontent.com/google/fonts/main/ofl/inter/OFL.txt).
- Local license: `LICENSE-Inter.txt`.
- Copyright: 2020 The Inter Project Authors.

The file is the Latin subset returned by the [official Google Fonts CSS API](https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,100..900&display=swap) for a modern browser. It was downloaded without font editing. The SIL Open Font License 1.1 notice accompanies the binary. The CSS alias does not rename the internal font family.

## Original wordmark and retained faces

The original `instrument-sans-latin-f06bf9da.woff2` and its `LICENSE-Instrument-Sans.txt` remain in use for the OnSell wordmark. Its CSS family alias is `OnSell Instrument Sans` and declared weights are 400–700. It is preloaded in both locales so the logo lettering remains consistent when the page typography changes.

Existing Noto Sans Arabic and Geist Mono files and their license notices remain in use. English pages preload Inter and Instrument Sans. Arabic pages preload their two Noto Sans Arabic files and Instrument Sans. Other existing font files remain available to older builds.
