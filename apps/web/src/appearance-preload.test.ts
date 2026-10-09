import { afterEach, describe, expect, it } from "vitest";
import INDEX from "../index.html?raw";
import SCRIPT from "../public/hush-appearance.js?raw";

type Preload = {
  search?: string;
  storage?: Record<string, string> | "throws";
  dark?: boolean;
};

/** Runs the head script against a fresh <html> with the given storage, query and system scheme. */
function preload({ search = "", storage = {}, dark = false }: Preload = {}): DOMStringMap {
  const root = document.documentElement;
  for (const key of ["theme", "accent", "typography", "view"]) delete root.dataset[key];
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
  new Function("document", "location", "localStorage", "matchMedia", SCRIPT)(
    document,
    { search },
    localStorage,
    matchMedia,
  );
  return root.dataset;
}

describe("hush-appearance.js", () => {
  afterEach(() => {
    for (const key of ["theme", "accent", "typography", "view"]) {
      delete document.documentElement.dataset[key];
    }
  });

  it("is a classic script: no modules, no network, no output", () => {
    expect(SCRIPT).not.toMatch(/\bimport\b|\bexport\b|\bfetch\(|XMLHttpRequest|console\./);
  });

  it("applies saved choices before the app loads", () => {
    const data = preload({
      storage: { "hush-theme": "dark", "hush-accent": "rose", "hush-typography": "opencode" },
    });
    expect(data.theme).toBe("dark");
    expect(data.accent).toBe("rose");
    expect(data.typography).toBe("opencode");
    expect(data.view).toBeUndefined();
  });

  it("follows the system scheme and the defaults when nothing is saved", () => {
    expect(preload({ dark: true })).toMatchObject({
      theme: "dark",
      accent: "mono",
      typography: "hush",
    });
    expect(preload({ dark: false }).theme).toBe("light");
  });

  it("ignores values the app would not accept", () => {
    const data = preload({
      storage: { "hush-theme": "sepia", "hush-accent": "red", "hush-typography": "comic" },
    });
    expect(data).toMatchObject({ theme: "light", accent: "mono", typography: "hush" });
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
    expect(preload({ storage: "throws", dark: true })).toMatchObject({
      theme: "dark",
      accent: "mono",
      typography: "hush",
    });
  });

  it("is loaded by index.html before the module script", () => {
    const preloadAt = INDEX.indexOf('<script src="/hush-appearance.js"></script>');
    const moduleAt = INDEX.indexOf('<script type="module"');
    expect(preloadAt).toBeGreaterThan(-1);
    expect(preloadAt).toBeLessThan(INDEX.indexOf("</head>"));
    expect(preloadAt).toBeLessThan(moduleAt);
  });
});
