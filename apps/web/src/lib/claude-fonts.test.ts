import { afterEach, beforeEach, expect, test, vi } from "vitest";

const bridge = vi.hoisted(() => vi.fn());
vi.mock("./desktop", () => ({ desktopBridge: bridge }));

const localFonts = () =>
  (["sans", "mono"] as const).flatMap((family) =>
    (["normal", "italic"] as const).map((style) => ({
      family,
      style,
      data: new Uint8Array([119, 79, 70, 50]),
    })),
  );

const fontSetDescriptor = Object.getOwnPropertyDescriptor(document, "fonts");
let add = vi.fn();
let faceConstructor = vi.fn();
let fetchFont = vi.fn();
let save: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  bridge.mockReturnValue(null);
  add = vi.fn();
  faceConstructor = vi.fn();
  fetchFont = vi.fn();
  save = vi.spyOn(Storage.prototype, "setItem");
  vi.stubGlobal("fetch", fetchFont);
  Object.defineProperty(document, "fonts", { configurable: true, value: { add } });
  vi.stubGlobal(
    "FontFace",
    class {
      readonly load = vi.fn(async () => {
        if (typeof this.source === "string") throw new Error("Local font not installed");
        return this;
      });
      constructor(
        readonly family: string,
        readonly source: string | BufferSource,
        readonly descriptors: FontFaceDescriptors,
      ) {
        faceConstructor(family, source, descriptors);
      }
    },
  );
});

afterEach(() => {
  expect(fetchFont).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (fontSetDescriptor) Object.defineProperty(document, "fonts", fontSetDescriptor);
  else Reflect.deleteProperty(document, "fonts");
});

test("a browser without the optional desktop method keeps its fallback fonts", async () => {
  const { ensureClaudeFonts, claudeFontState } = await import("./claude-fonts");
  expect(claudeFontState()).toBe("idle");
  await ensureClaudeFonts();
  expect(claudeFontState()).toBe("unavailable");
  expect(faceConstructor).toHaveBeenCalledTimes(2);
  for (const [, source] of faceConstructor.mock.calls) {
    expect(source).toMatch(/^local\(/);
    expect(source).not.toContain("url(");
  }
  expect(add).not.toHaveBeenCalled();
});

test("an older desktop without font support remains usable", async () => {
  bridge.mockReturnValue({ version: "0.1.0" });
  const { ensureClaudeFonts, claudeFontState } = await import("./claude-fonts");
  await expect(ensureClaudeFonts()).resolves.toBeUndefined();
  expect(claudeFontState()).toBe("unavailable");
  expect(add).not.toHaveBeenCalled();
});

test("concurrent requests load local faces once and notify subscribers as they become ready", async () => {
  let finish!: (value: ReturnType<typeof localFonts>) => void;
  const loadClaudeFonts = vi.fn(
    () =>
      new Promise<ReturnType<typeof localFonts>>((resolve) => {
        finish = resolve;
      }),
  );
  bridge.mockReturnValue({ loadClaudeFonts });
  const { ensureClaudeFonts, claudeFontState, subscribeClaudeFonts } = await import(
    "./claude-fonts"
  );
  const states: string[] = [];
  const unsubscribe = subscribeClaudeFonts(() => states.push(claudeFontState()));
  const first = ensureClaudeFonts();
  const second = ensureClaudeFonts();
  expect(claudeFontState()).toBe("loading");
  expect(loadClaudeFonts).toHaveBeenCalledOnce();
  expect(add).not.toHaveBeenCalled();
  const payload = localFonts();
  finish(payload);
  await Promise.all([first, second]);
  expect(claudeFontState()).toBe("ready");
  expect(states).toEqual(["loading", "ready"]);
  expect(faceConstructor).toHaveBeenCalledTimes(4);
  expect(add).toHaveBeenCalledTimes(4);
  expect(new Set(faceConstructor.mock.calls.map(([family]) => family)).size).toBe(2);
  expect([...new Set(faceConstructor.mock.calls.map(([family]) => family))]).toEqual([
    "Hush Claude Sans",
    "Hush Claude Mono",
  ]);
  expect(faceConstructor.mock.calls.map(([, , descriptors]) => descriptors.style)).toEqual([
    "normal",
    "italic",
    "normal",
    "italic",
  ]);
  for (const [, source] of faceConstructor.mock.calls) expect(typeof source).not.toBe("string");
  for (const [face] of add.mock.calls) expect(face.load).toHaveBeenCalledOnce();
  unsubscribe();
  await ensureClaudeFonts();
  expect(loadClaudeFonts).toHaveBeenCalledOnce();
  expect(faceConstructor).toHaveBeenCalledTimes(4);
  expect(states).toEqual(["loading", "ready"]);
});

test("missing local fonts settle as unavailable without retrying the desktop on every render", async () => {
  const loadClaudeFonts = vi.fn().mockResolvedValue([]);
  bridge.mockReturnValue({ loadClaudeFonts });
  const { ensureClaudeFonts, claudeFontState } = await import("./claude-fonts");
  await ensureClaudeFonts();
  await ensureClaudeFonts();
  expect(claudeFontState()).toBe("unavailable");
  expect(loadClaudeFonts).toHaveBeenCalledOnce();
  expect(faceConstructor).toHaveBeenCalledTimes(2);
  expect(add).not.toHaveBeenCalled();
});

test("independently installed fonts can load in a browser using local sources only", async () => {
  vi.stubGlobal(
    "FontFace",
    class {
      readonly load = vi.fn(async () => this);
      constructor(family: string, source: string) {
        faceConstructor(family, source);
      }
    },
  );
  const { ensureClaudeFonts, claudeFontState } = await import("./claude-fonts");
  await ensureClaudeFonts();
  expect(claudeFontState()).toBe("ready");
  expect(faceConstructor).toHaveBeenCalledTimes(2);
  for (const [, source] of faceConstructor.mock.calls) {
    expect(source).toMatch(/^local\(/);
    expect(source).not.toContain("url(");
  }
  expect(add).toHaveBeenCalledTimes(2);
});

test("a browser without the font loading API still settles safely", async () => {
  vi.stubGlobal("FontFace", undefined);
  const { ensureClaudeFonts, claudeFontState } = await import("./claude-fonts");
  await expect(ensureClaudeFonts()).resolves.toBeUndefined();
  expect(claudeFontState()).toBe("unavailable");
  expect(add).not.toHaveBeenCalled();
});

test.each([
  ["unknown family", () => [{ ...localFonts()[0], family: "untrusted" }, ...localFonts().slice(1)]],
  [
    "remote source",
    () => [
      { ...localFonts()[0], data: "url(https://example.com/font.woff2)" },
      ...localFonts().slice(1),
    ],
  ],
  ["empty bytes", () => [{ ...localFonts()[0], data: new Uint8Array() }, ...localFonts().slice(1)]],
  [
    "oversized bytes",
    () => [{ ...localFonts()[0], data: new Uint8Array(1024 * 1024 + 1) }, ...localFonts().slice(1)],
  ],
  ["duplicate face", () => [localFonts()[0], localFonts()[0]]],
  ["missing regular mono", () => localFonts().filter((font) => font.family === "sans")],
  ["too many faces", () => [...localFonts(), localFonts()[0]]],
] as const)("an invalid font set with %s never enters the document", async (_label, fonts) => {
  bridge.mockReturnValue({ loadClaudeFonts: vi.fn().mockResolvedValue(fonts()) });
  const { ensureClaudeFonts, claudeFontState } = await import("./claude-fonts");
  await expect(ensureClaudeFonts()).resolves.toBeUndefined();
  expect(claudeFontState()).toBe("unavailable");
  expect(add).not.toHaveBeenCalled();
});

test("a failed desktop read is contained and subscribers can stop listening", async () => {
  const loadClaudeFonts = vi.fn().mockRejectedValue(new Error("Local font read failed"));
  bridge.mockReturnValue({ loadClaudeFonts });
  const { ensureClaudeFonts, claudeFontState, subscribeClaudeFonts } = await import(
    "./claude-fonts"
  );
  const listener = vi.fn();
  const unsubscribe = subscribeClaudeFonts(listener);
  const loading = ensureClaudeFonts();
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  await expect(loading).resolves.toBeUndefined();
  expect(claudeFontState()).toBe("unavailable");
  expect(listener).toHaveBeenCalledOnce();
  await ensureClaudeFonts();
  expect(loadClaudeFonts).toHaveBeenCalledOnce();
  expect(add).not.toHaveBeenCalled();
});

test("a rejected browser font decode leaves the preset's fallback available", async () => {
  bridge.mockReturnValue({ loadClaudeFonts: vi.fn().mockResolvedValue(localFonts()) });
  vi.stubGlobal(
    "FontFace",
    class {
      readonly load = vi.fn().mockRejectedValue(new Error("Unsupported local font"));
    },
  );
  const { ensureClaudeFonts, claudeFontState } = await import("./claude-fonts");
  await expect(ensureClaudeFonts()).resolves.toBeUndefined();
  expect(claudeFontState()).toBe("unavailable");
  expect(add).not.toHaveBeenCalled();
});

test("one failed face cannot partially register an otherwise decoded font set", async () => {
  const decoded: string[] = [];
  bridge.mockReturnValue({ loadClaudeFonts: vi.fn().mockResolvedValue(localFonts()) });
  vi.stubGlobal(
    "FontFace",
    class {
      readonly load = vi.fn(async () => {
        if (this.family === "Hush Claude Mono" && this.descriptors.style === "italic") {
          throw new Error("One invalid face");
        }
        decoded.push(this.family);
        return this;
      });
      constructor(
        readonly family: string,
        _source: BufferSource,
        readonly descriptors: FontFaceDescriptors,
      ) {}
    },
  );
  const { ensureClaudeFonts, claudeFontState } = await import("./claude-fonts");
  await ensureClaudeFonts();
  expect(decoded).toHaveLength(3);
  expect(claudeFontState()).toBe("unavailable");
  expect(add).not.toHaveBeenCalled();
});
