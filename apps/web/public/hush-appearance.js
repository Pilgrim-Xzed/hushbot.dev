/*
 * Runs in <head> before the stylesheet and the app bundle, so the first paint
 * already has the saved theme, accent, typography and language. It mirrors the
 * storage keys and allowed values of src/lib/theme.ts, src/lib/accent.ts,
 * src/lib/typography.ts and src/lib/i18n.ts, which take over once the bundle
 * loads. A classic script with no modules, no network and no output: whatever
 * fails, it exits.
 */
(() => {
  var ACCENTS = ["violet", "blue", "bronze", "rose", "neutral", "mono"];
  var TYPOGRAPHIES = ["macos", "hush", "opencode"];
  var LANGUAGES = ["en", "zh"];
  var storage = null;
  var root;
  var pet;
  var theme;
  var accent;
  var typography;
  var language;

  function read(key) {
    try {
      return storage ? storage.getItem(key) : null;
    } catch (_) {
      return null;
    }
  }

  function systemTheme() {
    return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function deviceLanguage() {
    var tag = typeof navigator === "object" && navigator ? navigator.language : "";
    return /^zh\b/i.test(tag || "") ? "zh" : "en";
  }

  try {
    root = document.documentElement;
    pet = /(?:^|[?&])view=pet(?:&|$)/.test(location.search);
    try {
      storage = localStorage;
    } catch (_) {
      storage = null;
    }
    theme = read("hush-theme");
    if (theme === "system") theme = systemTheme();
    else if (theme !== "light" && theme !== "dark") theme = "light";
    // The pet is a near-black pill over any desktop, whatever the app's theme.
    if (pet) theme = "dark";
    accent = read("hush-accent");
    if (ACCENTS.indexOf(accent) === -1) accent = "bronze";
    typography = read("hush-typography");
    if (TYPOGRAPHIES.indexOf(typography) === -1) typography = "hush";
    language = read("hush-language");
    if (LANGUAGES.indexOf(language) === -1) language = deviceLanguage();
    root.dataset.theme = theme;
    root.dataset.accent = accent;
    root.dataset.typography = typography;
    root.lang = language === "zh" ? "zh-CN" : "en";
    if (pet) root.dataset.view = "pet";
  } catch (_) {
    // First paint falls back to the stylesheet defaults; the app corrects it.
  }
})();
