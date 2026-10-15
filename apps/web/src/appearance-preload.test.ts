import { afterEach, describe, expect, it } from "vitest";
import INDEX from "../index.html?raw";
import SCRIPT from "../public/hush-appearance.js?raw";

type Preload = {
  search?: string;
  storage?: Record<string, string> | "throws";
  dark?: boolean;
  /** What the device reads in, as navigator.language reports it. */
  language?: string;
};

/** Runs the head script against a fresh <html> with the given storage, query, system scheme and device language. */
function preload({
  search = "",
  storage = {},
  dark = false,
  language = "en-US",
}: Preload = {}): DOMStringMap {
  const root = document.documentElement;
  for (const key of ["theme", "accent", "typography", "view"]) delete root.dataset[key];
  root.lang = "";
  const localStorage =
    storage === "throws"
      ? new Proxy(
          {},
          {
            get() {
              throw new Error("storage blocked");
            },
          },
        )
      : { getItem: (key: string) => storage[key] ?? null };
  const matchMedia = (query: string) => ({ matches: dark && query.includes("dark") });
  new Function("document", "location", "localStorage", "matchMedia", "navigator", SCRIPT)(
    document,
    { search },
    localStorage,
    matchMedia,
    { language },
  );
  return root.dataset;
}

const lang = () => document.documentElement.lang;

describe("hush-appearance.js", () => {
  afterEach(() => {
    for (const key of ["theme", "accent", "typography", "view"]) {
      delete document.documentElement.dataset[key];
    }
    document.documentElement.lang = "";
  });

  it("is a classic script: no modules, no network, no output", () => {
    expect(SCRIPT).not.toMatch(/\bimport\b|\bexport\b|\bfetch\(|XMLHttpRequest|console\./);
  });

  it("applies saved choices before the app loads", () => {
    const data = preload({
      storage: {
        "hush-theme": "dark",
        "hush-accent": "rose",
        "hush-typography": "opencode",
        "hush-language": "zh",
      },
    });
    expect(data.theme).toBe("dark");
    expect(data.accent).toBe("rose");
    expect(data.typography).toBe("opencode");
    expect(data.view).toBeUndefined();
    expect(lang()).toBe("zh-CN");
    preload({ storage: { "hush-language": "en" }, language: "zh-CN" });
    expect(lang()).toBe("en");
  });

  it("starts light even on a dark device when nothing is saved", () => {
    expect(preload({ dark: true })).toMatchObject({
      theme: "light",
      accent: "bronze",
      typography: "hush",
    });
    expect(lang()).toBe("en");
    expect(preload({ dark: false }).theme).toBe("light");
  });

  it.each([true, false])("follows the device only for a saved System choice (dark: %s)", (dark) => {
    expect(preload({ storage: { "hush-theme": "system" }, dark }).theme).toBe(
      dark ? "dark" : "light",
    );
  });

  it.each(["light", "dark"])("preserves saved monochrome in the %s theme", (theme) => {
    const storage = { "hush-theme": theme, "hush-accent": "mono" };
    expect(preload({ storage, dark: theme !== "dark" })).toMatchObject({
      theme,
      accent: "mono",
    });
    expect(storage["hush-accent"]).toBe("mono");
  });

  it("falls back to Hush for a saved Claude Code preference without replacing the saved theme or accent", () => {
    expect(
      preload({
        storage: {
          "hush-typography": "claude-code",
          "hush-theme": "light",
          "hush-accent": "rose",
        },
        dark: true,
      }),
    ).toMatchObject({ typography: "hush", theme: "light", accent: "rose" });
  });

  it("follows the device's language when none is saved", () => {
    preload({ language: "zh-CN" });
    expect(lang()).toBe("zh-CN");
    preload({ language: "zh-Hans-CN" });
    expect(lang()).toBe("zh-CN");
    preload({ language: "en-GB" });
    expect(lang()).toBe("en");
    preload({ language: "fr" });
    expect(lang()).toBe("en");
  });

  it("ignores values the app would not accept", () => {
    const data = preload({
      storage: {
        "hush-theme": "sepia",
        "hush-accent": "red",
        "hush-typography": "comic",
        "hush-language": "fr",
      },
      dark: true,
    });
    expect(data).toMatchObject({ theme: "light", accent: "bronze", typography: "hush" });
    expect(lang()).toBe("en");
  });

  it("forces the pet window dark and marks the view", () => {
    const data = preload({ search: "?view=pet", storage: { "hush-theme": "light" } });
    expect(data.theme).toBe("dark");
    expect(data.view).toBe("pet");
    expect(preload({ search: "?x=1&view=pet" }).view).toBe("pet");
    expect(preload({ search: "?view=petting" }).view).toBeUndefined();
  });

  it("never throws when storage is blocked", () => {
    expect(() => preload({ storage: "throws" })).not.toThrow();
    expect(preload({ storage: "throws", dark: true, language: "zh-CN" })).toMatchObject({
      theme: "light",
      accent: "bronze",
      typography: "hush",
    });
    expect(lang()).toBe("zh-CN");
  });

  it("is loaded by index.html before the module script", () => {
    const preloadAt = INDEX.indexOf('<script src="/hush-appearance.js"></script>');
    const moduleAt = INDEX.indexOf('<script type="module"');
    expect(preloadAt).toBeGreaterThan(-1);
    expect(preloadAt).toBeLessThan(INDEX.indexOf("</head>"));
    expect(preloadAt).toBeLessThan(moduleAt);
  });
});
