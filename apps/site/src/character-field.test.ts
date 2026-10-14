import { describe, expect, test } from "vitest";
import type { QuietBox } from "./character-field";
import {
  bandScale,
  boxDistance,
  brightness,
  CELL_HEIGHT,
  CELL_WIDTH,
  cellHash,
  columnGrain,
  createNoise3,
  dotFrom,
  EMPTY,
  EMPTY_SHARE,
  GLYPHS,
  GRAY,
  glyphFrom,
  gridSize,
  hash32,
  isBlue,
  LETTERS,
  LEVELS,
  mulberry32,
  occupancy,
  quietAt,
  SALT,
  smoothstep,
  stepAlpha,
} from "./character-field";

const box = (overrides: Partial<QuietBox> = {}): QuietBox => ({
  left: 100,
  top: 100,
  right: 300,
  bottom: 200,
  radius: 20,
  floor: 0.3,
  reach: 48,
  opaque: true,
  ...overrides,
});

describe("randomness", () => {
  test("mulberry32 repeats for a seed and stays in 0..1", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const draws = Array.from({ length: 1000 }, () => a());
    expect(draws).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(Math.min(...draws)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...draws)).toBeLessThan(1);
    expect(mulberry32(43)()).not.toBe(mulberry32(42)());
  });

  test("hash32 is a stable unsigned mix", () => {
    expect(hash32(1)).toBe(hash32(1));
    expect(hash32(1)).not.toBe(hash32(2));
    for (const value of [0, 1, -1, 0x7fffffff, 123456789]) {
      expect(Number.isInteger(hash32(value))).toBe(true);
      expect(hash32(value)).toBeGreaterThanOrEqual(0);
      expect(hash32(value)).toBeLessThan(2 ** 32);
    }
  });

  test("cellHash is fixed per cell and purpose, and spreads evenly", () => {
    expect(cellHash(3, 7, SALT.pick)).toBe(cellHash(3, 7, SALT.pick));
    expect(cellHash(3, 7, SALT.pick)).not.toBe(cellHash(3, 7, SALT.blank));
    expect(cellHash(3, 7, SALT.pick)).not.toBe(cellHash(7, 3, SALT.pick));
    const buckets = new Array<number>(10).fill(0);
    for (let row = 0; row < 100; row += 1) {
      for (let col = 0; col < 100; col += 1) {
        const value = cellHash(col, row, SALT.grain);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThan(1);
        buckets[Math.floor(value * 10)] = (buckets[Math.floor(value * 10)] ?? 0) + 1;
      }
    }
    for (const count of buckets) expect(Math.abs(count - 1000)).toBeLessThan(120);
  });
});

describe("noise", () => {
  const noise = createNoise3(mulberry32(7));

  test("is deterministic for a seed", () => {
    const again = createNoise3(mulberry32(7));
    for (let i = 0; i < 50; i += 1)
      expect(again(i * 0.37, i * 0.11, 2)).toBe(noise(i * 0.37, i * 0.11, 2));
    expect(createNoise3(mulberry32(8))(0.3, 0.4, 0.5)).not.toBe(noise(0.3, 0.4, 0.5));
  });

  test("stays about -1..1 and uses most of that range", () => {
    let low = 0;
    let high = 0;
    for (let i = 0; i < 4000; i += 1) {
      const value = noise(i * 0.173, i * 0.091, i * 0.047);
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    expect(low).toBeGreaterThanOrEqual(-1.01);
    expect(high).toBeLessThanOrEqual(1.01);
    expect(high - low).toBeGreaterThan(1.2);
  });

  test("is continuous: a tiny step moves it a tiny amount", () => {
    for (let i = 0; i < 200; i += 1) {
      const x = i * 0.21;
      const y = i * 0.13;
      expect(Math.abs(noise(x + 0.001, y, 1) - noise(x, y, 1))).toBeLessThan(0.02);
    }
  });
});

describe("field shaping", () => {
  test("smoothstep clamps and eases", () => {
    expect(smoothstep(0, 1, -1)).toBe(0);
    expect(smoothstep(0, 1, 2)).toBe(1);
    expect(smoothstep(0, 1, 0.5)).toBe(0.5);
  });

  test("brightness stays in 0..1 and rises with the broad octave", () => {
    for (const fine of [-1, -0.3, 0, 0.4, 1]) {
      let previous = -1;
      for (let broad = -1; broad <= 1; broad += 0.05) {
        const value = brightness(broad, fine);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
        expect(value).toBeGreaterThanOrEqual(previous);
        previous = value;
      }
    }
    expect(brightness(-1, -1)).toBe(0);
    expect(brightness(1, 1)).toBe(1);
  });

  test("bands are 180 to 340 px across, scaled to the panel", () => {
    expect(bandScale(0, 0)).toBe(1 / 180);
    expect(bandScale(1040, 320)).toBe(1 / 340);
    expect(bandScale(600, 300)).toBeCloseTo(1 / 240);
  });

  test("occupancy rises from sparse to mostly full", () => {
    expect(occupancy(0)).toBeCloseTo(0.08);
    expect(occupancy(1)).toBeCloseTo(0.82);
    expect(occupancy(0.3)).toBeGreaterThan(occupancy(0.1));
  });

  test("blue only pools where the field is already bright", () => {
    expect(isBlue(0.39, 1, 1)).toBe(false);
    expect(isBlue(0.6, 0.5, 0.5)).toBe(true);
    expect(isBlue(0.6, 0.2, 0.5)).toBe(false);
  });

  test("ink steps run from barely there to the head of a stream", () => {
    expect(stepAlpha(0, GRAY)).toBeCloseTo(GRAY.low);
    expect(stepAlpha(LEVELS - 1, GRAY)).toBeCloseTo(GRAY.high);
    expect(stepAlpha(5, GRAY)).toBeGreaterThan(stepAlpha(4, GRAY));
  });
});

describe("quiet boxes", () => {
  test("distance is negative inside, zero on the edge, positive outside", () => {
    expect(boxDistance(200, 150, box())).toBeLessThan(0);
    expect(boxDistance(200, 100, box())).toBeCloseTo(0);
    expect(boxDistance(200, 60, box())).toBeCloseTo(40);
  });

  test("an opaque box hides its cells; calm eases out to its reach", () => {
    expect(quietAt(200, 150, [box()])).toBe(0);
    expect(quietAt(200, 99.99, [box()])).toBeCloseTo(0.3, 2);
    expect(quietAt(200, 20, [box()])).toBe(1);
    expect(quietAt(200, 75, [box()])).toBeGreaterThan(0.3);
    expect(quietAt(200, 75, [box()])).toBeLessThan(1);
  });

  test("words are not opaque: inside them the field only drops to their floor", () => {
    expect(quietAt(200, 150, [box({ opaque: false, floor: 0.04 })])).toBeCloseTo(0.04);
  });

  test("the quietest box wins", () => {
    const words = box({ left: 0, right: 80, top: 0, bottom: 20, opaque: false, floor: 0.04 });
    expect(quietAt(40, 10, [box(), words])).toBeCloseTo(0.04);
    expect(quietAt(200, 150, [words, box()])).toBe(0);
  });
});

describe("grid", () => {
  test("cells cover the canvas at each density, capped at 2", () => {
    expect(gridSize(1040, 320, 2)).toEqual({
      dpr: 2,
      width: 2080,
      height: 640,
      tileWidth: CELL_WIDTH * 2,
      tileHeight: CELL_HEIGHT * 2,
      cols: 116,
      rows: 23,
    });
    expect(gridSize(1040, 320, 1)).toMatchObject({ cols: 116, rows: 23, tileWidth: 9 });
    expect(gridSize(339, 300, 3)).toMatchObject({ dpr: 2, width: 678, cols: 38, rows: 22 });
    expect(gridSize(339, 300, 0)).toMatchObject({ dpr: 1, cols: 38, rows: 22 });
    const fractional = gridSize(844, 300, 1.5);
    expect(fractional.tileWidth).toBe(14);
    expect(fractional.cols * fractional.tileWidth).toBeGreaterThanOrEqual(fractional.width);
    expect(fractional.rows * fractional.tileHeight).toBeGreaterThanOrEqual(fractional.height);
  });

  test("column grain is an even spread: every rank once", () => {
    const grain = columnGrain(40, 30, SALT.grain);
    const sorted = [...grain].sort((a, b) => a - b);
    sorted.forEach((value, rank) => {
      expect(value).toBeCloseTo(rank / grain.length, 6);
    });
  });

  test("column grain runs down columns more than across rows", () => {
    const cols = 60;
    const rows = 40;
    const grain = columnGrain(cols, rows, SALT.tone);
    let down = 0;
    let across = 0;
    for (let row = 0; row < rows - 1; row += 1) {
      for (let col = 0; col < cols - 1; col += 1) {
        const here = grain[row * cols + col] ?? 0;
        down += Math.abs(here - (grain[(row + 1) * cols + col] ?? 0));
        across += Math.abs(here - (grain[row * cols + col + 1] ?? 0));
      }
    }
    expect(down).toBeLessThan(across * 0.75);
  });

  test("a bigger grid keeps the order of the cells it already had", () => {
    const small = columnGrain(20, 10, SALT.grain);
    const large = columnGrain(26, 14, SALT.grain);
    const shared: [number, number][] = [];
    for (let row = 0; row < 10; row += 1) {
      for (let col = 0; col < 20; col += 1) {
        shared.push([small[row * 20 + col] ?? 0, large[row * 26 + col] ?? 0]);
      }
    }
    const bySmall = shared
      .map((_, index) => index)
      .sort((a, b) => (shared[a]?.[0] ?? 0) - (shared[b]?.[0] ?? 0));
    const byLarge = shared
      .map((_, index) => index)
      .sort((a, b) => (shared[a]?.[1] ?? 0) - (shared[b]?.[1] ?? 0));
    expect(byLarge).toEqual(bySmall);
    expect(columnGrain(20, 10, SALT.grain)).toEqual(small);
  });
});

describe("glyphs", () => {
  test("a share of cells stay empty; lowercase is three times as likely", () => {
    const random = mulberry32(5);
    const counts = new Map<string, number>();
    let empty = 0;
    let highest = -1;
    const draws = 60000;
    for (let n = 0; n < draws; n += 1) {
      const index = glyphFrom(random(), random());
      if (index === EMPTY) {
        empty += 1;
        continue;
      }
      highest = Math.max(highest, index);
      const kind = /[a-z]/.test(LETTERS[index] ?? "") ? "lower" : "other";
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    // One assertion after the loop: an expect per draw takes seconds on CI and times out.
    expect(highest).toBeLessThan(LETTERS.length);
    expect(empty / draws).toBeCloseTo(EMPTY_SHARE, 1);
    const lowerPerChar = (counts.get("lower") ?? 0) / 26;
    const otherPerChar = (counts.get("other") ?? 0) / (LETTERS.length - 26);
    expect(lowerPerChar / otherPerChar).toBeGreaterThan(2.7);
    expect(lowerPerChar / otherPerChar).toBeLessThan(3.3);
  });

  test("the edges of a draw map to the first and last pick", () => {
    expect(glyphFrom(EMPTY_SHARE - 0.001, 0.5)).toBe(EMPTY);
    expect(glyphFrom(0.5, 0)).toBe(0);
    expect(glyphFrom(0.5, 0.999999)).toBe(LETTERS.length - 1);
  });

  test("dim cells show mostly nothing, then a dot, a middle dot, a dash", () => {
    expect(dotFrom(0.2)).toBe(EMPTY);
    expect(GLYPHS[dotFrom(0.6)]).toBe(".");
    expect(GLYPHS[dotFrom(0.9)]).toBe("·");
    expect(GLYPHS[dotFrom(0.99)]).toBe("-");
  });
});
