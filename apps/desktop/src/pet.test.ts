import { readFileSync } from "node:fs";
import type { Rectangle } from "electron";
import { describe, expect, it } from "vitest";
import type { PetAnchor, PetSize } from "./pet.js";
import {
  clampAnchor,
  defaultPetAnchor,
  formatStoredAnchor,
  mainIntentUrl,
  moveAnchor,
  PET_CHANNELS,
  PET_COORD_MAX,
  PET_DRAG_MAX,
  PET_INITIAL,
  PET_MARGIN,
  PET_MAX,
  PET_MIN,
  parseDragDelta,
  parsePetIntent,
  parsePetSize,
  parseStoredAnchor,
  petBoundsAt,
  petSupported,
  petUrl,
  scalePetSize,
} from "./pet.js";
import { DEFAULT_WEB_URL, isSameOrigin } from "./url-policy.js";

const UUID = "3f2b8c1e-9a4d-4e7b-8c2f-1d5e6a7b8c9d";
const CUID = "clx9k2v3b0000qz8h4f7d2m1n";

/** Below a macOS menu bar and above the Dock. */
const MAC = { x: 0, y: 25, width: 1440, height: 875 };
/** A secondary display left of and above the primary. */
const LEFT = { x: -1920, y: -200, width: 1920, height: 1040 };
/** A secondary display right of MAC. */
const RIGHT = { x: 1440, y: 0, width: 1920, height: 1055 };
const WIN_TASKBAR_RIGHT = { x: 0, y: 0, width: 1872, height: 1080 };
const WIN_TASKBAR_LEFT = { x: 48, y: 0, width: 1872, height: 1080 };
const SIZES: PetSize[] = [PET_MIN, PET_INITIAL, { width: 167, height: 99 }, PET_MAX];

function inside(bounds: Rectangle, workArea: Rectangle): boolean {
  return (
    bounds.x >= workArea.x &&
    bounds.y >= workArea.y &&
    bounds.x + bounds.width <= workArea.x + workArea.width &&
    bounds.y + bounds.height <= workArea.y + workArea.height
  );
}

function expectIntegers(record: object) {
  for (const value of Object.values(record)) expect(Number.isInteger(value)).toBe(true);
}

describe("defaultPetAnchor", () => {
  it("starts at the bottom-right of the work area with a margin", () => {
    for (const workArea of [MAC, LEFT, WIN_TASKBAR_RIGHT, WIN_TASKBAR_LEFT]) {
      const bounds = petBoundsAt(defaultPetAnchor(workArea, PET_INITIAL), PET_INITIAL, workArea);
      expect(bounds).toEqual({
        x: workArea.x + workArea.width - PET_MARGIN - PET_INITIAL.width,
        y: workArea.y + workArea.height - PET_MARGIN - PET_INITIAL.height,
        ...PET_INITIAL,
      });
    }
    expect(defaultPetAnchor(MAC, PET_INITIAL)).toEqual({ cx: 1340, bottom: 884 });
    expect(petBoundsAt(defaultPetAnchor(MAC, PET_INITIAL), PET_INITIAL, MAC)).toEqual({
      x: 1256,
      y: 744,
      width: 168,
      height: 140,
    });
  });

  it("lands exactly in the corner for odd sizes too", () => {
    const size = { width: 167, height: 99 };
    expect(petBoundsAt(defaultPetAnchor(MAC, size), size, MAC)).toEqual({
      x: 1440 - PET_MARGIN - 167,
      y: 25 + 875 - PET_MARGIN - 99,
      ...size,
    });
  });

  it("stays inside a work area too small for the pet and its margin", () => {
    const tiny = { x: 10, y: 10, width: 100, height: 60 };
    const anchor = defaultPetAnchor(tiny, PET_MAX);
    expectIntegers(anchor);
    expect(petBoundsAt(anchor, PET_MAX, tiny)).toEqual(tiny);
  });
});

describe("petBoundsAt", () => {
  it("puts the bottom-center on the anchor", () => {
    expect(petBoundsAt({ cx: 700, bottom: 500 }, PET_INITIAL, MAC)).toEqual({
      x: 616,
      y: 360,
      width: 168,
      height: 140,
    });
  });

  it("keeps the bottom-center fixed as the pet grows or shrinks", () => {
    const anchor = { cx: 700, bottom: 600 };
    for (const size of SIZES) {
      const bounds = petBoundsAt(anchor, size, MAC);
      expect(bounds.width).toBe(size.width);
      expect(bounds.height).toBe(size.height);
      expect(Math.abs(bounds.x + bounds.width / 2 - anchor.cx)).toBeLessThanOrEqual(0.5);
      expect(bounds.y + bounds.height).toBe(anchor.bottom);
    }
  });

  it("shifts, never shrinks, to stay inside the work area at every edge", () => {
    const size = PET_INITIAL;
    expect(petBoundsAt({ cx: 10, bottom: 400 }, size, MAC)).toMatchObject({ x: 0, y: 260 });
    expect(petBoundsAt({ cx: 1435, bottom: 400 }, size, MAC)).toMatchObject({ x: 1440 - 168 });
    expect(petBoundsAt({ cx: 700, bottom: 30 }, size, MAC)).toMatchObject({ y: 25 });
    expect(petBoundsAt({ cx: 700, bottom: 5000 }, size, MAC)).toMatchObject({ y: 900 - 140 });
    for (const anchor of [
      { cx: -9999, bottom: -9999 },
      { cx: 9999, bottom: 9999 },
      { cx: 9999, bottom: -9999 },
      { cx: -9999, bottom: 9999 },
    ]) {
      for (const pet of SIZES) {
        const bounds = petBoundsAt(anchor, pet, MAC);
        expect(inside(bounds, MAC)).toBe(true);
        expect({ width: bounds.width, height: bounds.height }).toEqual(pet);
      }
    }
  });

  it("places and clamps on a secondary display at negative coordinates", () => {
    expect(petBoundsAt({ cx: -960, bottom: 300 }, PET_INITIAL, LEFT)).toEqual({
      x: -1044,
      y: 160,
      ...PET_INITIAL,
    });
    expect(petBoundsAt({ cx: -5000, bottom: -5000 }, PET_INITIAL, LEFT)).toMatchObject({
      x: -1920,
      y: -200,
    });
    expect(petBoundsAt({ cx: 0, bottom: 1000 }, PET_INITIAL, LEFT)).toMatchObject({
      x: -168,
      y: 840 - 140,
    });
  });

  it("never sizes the pet larger than a tiny work area", () => {
    const bounds = petBoundsAt({ cx: 500, bottom: 500 }, PET_MAX, {
      x: 0,
      y: 0,
      width: 100,
      height: 60,
    });
    expect(bounds).toEqual({ x: 0, y: 0, width: 100, height: 60 });
  });

  it("only returns integers", () => {
    const workArea = { x: 0.5, y: 24.5, width: 1439.5, height: 875.25 };
    for (const size of [...SIZES, { width: 167.5, height: 99.5 }]) {
      for (const anchor of [
        { cx: 700.5, bottom: 600.25 },
        { cx: -1, bottom: -1 },
        { cx: 5000, bottom: 5000 },
      ]) {
        const bounds = petBoundsAt(anchor, size, workArea);
        expectIntegers(bounds);
        expect(inside(bounds, workArea)).toBe(true);
      }
    }
    expectIntegers(
      petBoundsAt({ cx: 0, bottom: 0 }, PET_MAX, { x: 0, y: 0, width: 99.5, height: 59.5 }),
    );
  });
});

describe("clampAnchor", () => {
  it("leaves an anchor that already fits alone", () => {
    expect(clampAnchor({ cx: 700, bottom: 500 }, PET_INITIAL, MAC)).toEqual({
      cx: 700,
      bottom: 500,
    });
  });

  it("returns where the clamped pet actually is", () => {
    expect(clampAnchor({ cx: -50, bottom: 5000 }, PET_INITIAL, MAC)).toEqual({
      cx: 84,
      bottom: 900,
    });
  });

  it("is stable: the clamped anchor maps back to the same bounds", () => {
    for (const size of SIZES) {
      for (const anchor of [
        { cx: 701, bottom: 333 },
        { cx: -40, bottom: 9000 },
        { cx: 1439, bottom: 26 },
      ]) {
        const clamped = clampAnchor(anchor, size, MAC);
        expectIntegers(clamped);
        expect(petBoundsAt(clamped, size, MAC)).toEqual(petBoundsAt(anchor, size, MAC));
        expect(clampAnchor(clamped, size, MAC)).toEqual(clamped);
      }
    }
  });

  it("pulls a pet off an unplugged display onto the remaining one", () => {
    const onLeft = clampAnchor({ cx: -960, bottom: 500 }, PET_INITIAL, LEFT);
    const rehomed = clampAnchor(onLeft, PET_INITIAL, MAC);
    expect(inside(petBoundsAt(rehomed, PET_INITIAL, MAC), MAC)).toBe(true);
    expect(rehomed).toEqual({ cx: 84, bottom: 500 });
  });
});

describe("parseDragDelta", () => {
  it("accepts finite steps up to the limit and rounds them", () => {
    expect(parseDragDelta(3, -4)).toEqual({ dx: 3, dy: -4 });
    expect(parseDragDelta(2.4, -2.6)).toEqual({ dx: 2, dy: -3 });
    expect(parseDragDelta(PET_DRAG_MAX, -PET_DRAG_MAX)).toEqual({
      dx: PET_DRAG_MAX,
      dy: -PET_DRAG_MAX,
    });
    const tiny = parseDragDelta(-0.4, 0);
    expect(Object.is(tiny?.dx, 0)).toBe(true);
  });

  it("rejects anything else", () => {
    for (const [dx, dy] of [
      [Number.NaN, 0],
      [0, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, 0],
      [PET_DRAG_MAX + 0.5, 0],
      [0, -PET_DRAG_MAX - 1],
      [1e9, 1e9],
      ["4", 0],
      [0, null],
      [undefined, 0],
      [undefined, undefined],
      [{}, []],
    ] as const) {
      expect(parseDragDelta(dx, dy)).toBeNull();
    }
  });
});

describe("moveAnchor", () => {
  it("adds the step and keeps both coordinates within range", () => {
    expect(moveAnchor({ cx: 10, bottom: 20 }, { dx: -15, dy: 5 })).toEqual({ cx: -5, bottom: 25 });
    expect(
      moveAnchor({ cx: PET_COORD_MAX - 1, bottom: -PET_COORD_MAX }, { dx: 4096, dy: -4096 }),
    ).toEqual({
      cx: PET_COORD_MAX,
      bottom: -PET_COORD_MAX,
    });
  });

  it("follows the pointer past an edge so the pet can cross onto the next display", () => {
    // What main does: start from where the pet is, move the raw anchor, clamp onto the
    // display nearest it.
    let raw: PetAnchor = clampAnchor({ cx: 1400, bottom: 600 }, PET_INITIAL, MAC);
    const placed: Rectangle[] = [];
    for (let step = 0; step < 20; step += 1) {
      raw = moveAnchor(raw, { dx: 20, dy: 0 });
      const workArea = raw.cx < MAC.x + MAC.width ? MAC : RIGHT;
      placed.push(petBoundsAt(clampAnchor(raw, PET_INITIAL, workArea), PET_INITIAL, workArea));
    }
    expect(inside(placed[0]!, MAC)).toBe(true);
    expect(inside(placed.at(-1)!, RIGHT)).toBe(true);
  });
});

describe("stored position", () => {
  it("writes only the anchor and reads it back", () => {
    const anchor = { cx: 1340, bottom: 884 };
    const text = formatStoredAnchor(anchor);
    expect(JSON.parse(text)).toEqual(anchor);
    expect(Object.keys(JSON.parse(text))).toEqual(["cx", "bottom"]);
    expect(parseStoredAnchor(text)).toEqual(anchor);
    for (const other of [
      { cx: -1044, bottom: -60 },
      { cx: 0, bottom: 0 },
      { cx: PET_COORD_MAX, bottom: -PET_COORD_MAX },
    ]) {
      expect(parseStoredAnchor(formatStoredAnchor(other))).toEqual(other);
    }
  });

  it("restores every default and clamped anchor exactly", () => {
    for (const workArea of [MAC, LEFT, WIN_TASKBAR_LEFT]) {
      for (const size of SIZES) {
        const anchor = defaultPetAnchor(workArea, size);
        const restored = parseStoredAnchor(formatStoredAnchor(anchor));
        expect(restored).toEqual(anchor);
        expect(petBoundsAt(restored!, size, workArea)).toEqual(petBoundsAt(anchor, size, workArea));
      }
    }
  });

  it("drops unknown fields", () => {
    expect(parseStoredAnchor('{"cx":1,"bottom":2,"note":"hi"}')).toEqual({ cx: 1, bottom: 2 });
  });

  it("rejects anything but two in-range integers", () => {
    for (const text of [
      "",
      "not json",
      "null",
      "42",
      '"cx"',
      "[1,2]",
      "{}",
      '{"cx":1}',
      '{"bottom":2}',
      '{"cx":1.5,"bottom":2}',
      '{"cx":"1","bottom":2}',
      '{"cx":null,"bottom":2}',
      '{"cx":true,"bottom":2}',
      '{"cx":1e400,"bottom":2}',
      `{"cx":${PET_COORD_MAX + 1},"bottom":2}`,
      `{"cx":1,"bottom":${-PET_COORD_MAX - 1}}`,
    ]) {
      expect(parseStoredAnchor(text)).toBeNull();
    }
  });
});

describe("scalePetSize", () => {
  it("turns the reported CSS size into whole window DIPs at the text size", () => {
    expect(scalePetSize({ width: 168, height: 140 }, 1)).toEqual({ width: 168, height: 140 });
    expect(scalePetSize({ width: 168, height: 140 }, 1.25)).toEqual({ width: 210, height: 175 });
    expect(scalePetSize({ width: 101, height: 77 }, 1.1)).toEqual({ width: 112, height: 85 });
    expect(scalePetSize({ width: 168, height: 140 }, 0.9)).toEqual({ width: 152, height: 126 });
  });
});

describe("parsePetSize", () => {
  it("rejects anything that is not two finite numbers", () => {
    for (const [width, height] of [
      [Number.NaN, 100],
      [100, Number.NaN],
      [Number.POSITIVE_INFINITY, 100],
      [100, Number.NEGATIVE_INFINITY],
      ["100", 100],
      [100, "100"],
      [null, 100],
      [100, undefined],
      [undefined, undefined],
      [{}, []],
    ] as const) {
      expect(parsePetSize(width, height)).toBeNull();
    }
  });

  it("rounds fractional sizes up", () => {
    expect(parsePetSize(167.2, 139.01)).toEqual({ width: 168, height: 140 });
  });

  it("clamps to the minimum and maximum", () => {
    expect(parsePetSize(1, -50)).toEqual(PET_MIN);
    expect(parsePetSize(10_000, 10_000)).toEqual(PET_MAX);
    expect(parsePetSize(PET_MAX.width + 0.5, PET_MIN.height - 0.5)).toEqual({
      width: PET_MAX.width,
      height: PET_MIN.height,
    });
  });
});

describe("parsePetIntent", () => {
  it("accepts a view with or without an opaque bot id", () => {
    expect(parsePetIntent({ view: "chat" })).toEqual({ view: "chat" });
    expect(parsePetIntent({ view: "call", botId: UUID })).toEqual({ view: "call", botId: UUID });
    expect(parsePetIntent({ view: "chat", botId: CUID })).toEqual({ view: "chat", botId: CUID });
  });

  it("drops every field it does not know", () => {
    expect(parsePetIntent({ view: "chat", botId: CUID, text: "hello", url: "https://x" })).toEqual({
      view: "chat",
      botId: CUID,
    });
  });

  it("rejects other views and non-objects", () => {
    for (const raw of [
      { view: "settings" },
      { view: "CHAT" },
      {},
      null,
      undefined,
      "chat",
      42,
      ["chat"],
    ]) {
      expect(parsePetIntent(raw)).toBeNull();
    }
  });

  it("rejects bad or overlong bot ids", () => {
    for (const botId of [
      "",
      "a".repeat(65),
      "../admin",
      "bot/1",
      "bot 1",
      "bot#1",
      "bot&view=call",
      "böt",
      123,
      null,
      {},
    ]) {
      expect(parsePetIntent({ view: "chat", botId })).toBeNull();
    }
    expect(parsePetIntent({ view: "chat", botId: "a".repeat(64) })).not.toBeNull();
  });
});

describe("mainIntentUrl", () => {
  it("sets only the fragment on the app origin", () => {
    const href = mainIntentUrl(DEFAULT_WEB_URL, { view: "call", botId: UUID });
    expect(href).toBe(`${DEFAULT_WEB_URL}/#view=call&bot=${UUID}`);
    expect(isSameOrigin(href, DEFAULT_WEB_URL)).toBe(true);
  });

  it("keeps the path and query and replaces an existing fragment", () => {
    const webUrl = "https://hush.example/app/?mode=desk#old";
    const url = new URL(mainIntentUrl(webUrl, { view: "chat", botId: CUID }));
    expect(url.origin).toBe("https://hush.example");
    expect(url.pathname).toBe("/app/");
    expect(url.search).toBe("?mode=desk");
    const params = new URLSearchParams(url.hash.slice(1));
    expect([...params.keys()]).toEqual(["view", "bot"]);
    expect(params.get("view")).toBe("chat");
    expect(params.get("bot")).toBe(CUID);
  });

  it("omits the bot when the intent has none", () => {
    expect(new URL(mainIntentUrl(DEFAULT_WEB_URL, { view: "chat" })).hash).toBe("#view=chat");
  });
});

describe("petUrl", () => {
  it("loads the pet surface on the app origin", () => {
    expect(petUrl(DEFAULT_WEB_URL)).toBe(`${DEFAULT_WEB_URL}/?view=pet`);
    expect(isSameOrigin(petUrl("https://hush.example/app"), "https://hush.example")).toBe(true);
  });
});

describe("petSupported", () => {
  it("runs on macOS and Windows", () => {
    expect(petSupported("darwin", {})).toBe(true);
    expect(petSupported("win32", {})).toBe(true);
    expect(petSupported("darwin", { WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
  });

  it("runs on Linux under X11", () => {
    expect(petSupported("linux", {})).toBe(true);
    expect(petSupported("linux", { DISPLAY: ":0", XDG_SESSION_TYPE: "x11" })).toBe(true);
    expect(petSupported("linux", { WAYLAND_DISPLAY: "" })).toBe(true);
  });

  it("is off under Wayland, which cannot position or raise windows", () => {
    expect(petSupported("linux", { WAYLAND_DISPLAY: "wayland-0" })).toBe(false);
    expect(petSupported("linux", { XDG_SESSION_TYPE: "wayland" })).toBe(false);
    expect(petSupported("linux", { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0" })).toBe(false);
  });
});

describe("pet preload", () => {
  const code = readFileSync(new URL("./pet-preload.cts", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

  it("defines the drag and reset channels", () => {
    expect(PET_CHANNELS).toEqual({
      resize: "pet:resize",
      open: "pet:open",
      drag: "pet:drag",
      dragEnd: "pet:drag-end",
      reset: "pet:reset",
      prepareConnection: "pet:prepare-connection",
    });
  });

  it("sends on exactly the PET_CHANNELS", () => {
    const channels = [...code.matchAll(/["'`](pet:[^"'`]*)["'`]/g)].map((match) => match[1]);
    expect(channels.sort()).toEqual(Object.values(PET_CHANNELS).sort());
  });

  it("exposes only hushPet and never ipcRenderer itself", () => {
    expect(code.match(/exposeInMainWorld\(/g)).toHaveLength(1);
    expect(code).toMatch(/exposeInMainWorld\("hushPet",/);
    const uses = code.match(/ipcRenderer[^\n]*/g) ?? [];
    expect(uses.length).toBe(Object.keys(PET_CHANNELS).length);
    for (const use of uses) expect(use).toMatch(/^ipcRenderer\.(?:send|invoke)\("pet:/);
  });

  it("exposes exactly the calls the pet page uses", () => {
    const calls = [...code.matchAll(/^\s+(\w+): \(/gm)].map((match) => match[1]);
    expect(calls).toEqual([
      "resize",
      "open",
      "dragBy",
      "dragEnd",
      "resetPosition",
      "prepareConnection",
    ]);
  });
});
