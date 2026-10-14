/**
 * The hero's character field: a monospaced grid of small characters, most of them barely
 * there, that brightens and fades in slow bands as a 3D noise field drifts across it,
 * like smoke over a terminal. Where the field runs bright, sparse vertical streams pass
 * through and re-roll each character they touch, the brightest pockets cool to research
 * blue, and now and then a short run is redacted. Around the prompt card and the words
 * on top, the field hushes. Every glyph is drawn once into an atlas of opaque tiles, so
 * a frame copies only the cells that changed. Each cell's texture is fixed to where it
 * sits, so a resize extends the field rather than reshuffling it, and the motion is
 * seeded, so every load starts from the same field. Nothing leaves the page.
 */

export type Random = () => number;
export type Noise3 = (x: number, y: number, z: number) => number;

/** A box the field quiets around, in CSS pixels from the canvas's top left. */
export type QuietBox = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  radius: number;
  /** How bright the field may get right at the box, and how far the calm reaches. */
  floor: number;
  reach: number;
  /** Opaque boxes hide what is under them, so those cells are skipped. */
  opaque: boolean;
};

/** The canvas and its cells, in device pixels. */
export type Grid = {
  dpr: number;
  width: number;
  height: number;
  tileWidth: number;
  tileHeight: number;
  cols: number;
  rows: number;
};

/** Cells in CSS pixels, as in the reference: 9 wide, 14 tall, with an 11 px face. */
export const CELL_WIDTH = 9;
export const CELL_HEIGHT = 14;
const FONT_SIZE = 11;

/** Letters and digits the field types with; dim cells show the dots after them. */
export const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFHKLMNRSXZ";
const DOTS = ".·-";
export const GLYPHS = LETTERS + DOTS;
export const EMPTY = 255;
/** Lowercase three times as likely as digits or capitals, as in the reference. */
const PICKS = Uint8Array.from(
  [...LETTERS].flatMap((char, index) =>
    Array.from({ length: /[a-z]/.test(char) ? 3 : 1 }, () => index),
  ),
);

/** Brightness steps per ink, from barely there to the head of a stream. */
export const LEVELS = 12;
/** Atlas rows: every step in gray, then in blue. A tile is column * ROWS + row. */
const ROWS = LEVELS * 2;
/** The blank tile, ground only, in the column after the last glyph; then the bars. */
const BLANK = GLYPHS.length * ROWS;
const BAR = (GLYPHS.length + 1) * ROWS;
export const GRAY = { low: 0.07, high: 0.6, curve: 1.25 };
const BLUE = { low: 0.22, high: 0.92, curve: 1 };

/**
 * The field's bands are about 340 px across, smaller on a small panel so a phone still
 * shows more than one; the fine octave is a third of that. Drift is per second in noise
 * units: slow, and diagonal.
 */
const BAND: [number, number] = [180, 340];
const FINE = 3;
const DRIFT = 0.022;
const EVOLVE = 0.035;

/** Streams fall a few rows a second and leave a tail that fades over a second or two. */
const STREAM_SPEED: [number, number] = [1.6, 4.8];
const TAIL_SECONDS = 1.6;
/** Share of characters re-rolled each second outside streams, and of cells left empty. */
const CHURN = 0.04;
export const EMPTY_SHARE = 0.12;

/**
 * Now and then a short run of characters in a bright band is struck out with a
 * redaction bar, held, and lifted on different characters: the field keeping a secret.
 * At most this many at once (0 turns them off), this many seconds apart, drawn on and
 * lifted a cell at a time.
 */
const REDACTIONS = 2;
const REDACT_GAP: [number, number] = [2.5, 6];
const REDACT_CELL = 0.06;
const REDACT_HOLD = 1.6;

const FRAME_MS = 1000 / 30;
const FADE_MS = 900;
const SEED = 0x6875_7368;
/** What each per-cell hash decides, so no two decisions share a stream. */
export const SALT = { blank: 0, pick: 16, dot: 32, gain: 48, grain: 64, tone: 80 } as const;

// Pure helpers: no DOM, safe to test.

/** Mulberry32: a tiny seeded generator, so the field moves the same on every load. */
export function mulberry32(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit integer mix: stateless randomness from a number. */
export function hash32(value: number): number {
  let h = value | 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

/** A uniform 0..1 fixed to a cell and a purpose, so a bigger grid keeps what it had. */
export function cellHash(col: number, row: number, salt: number): number {
  const column = hash32((SEED + salt) ^ Math.imul(col + 1, 73856093));
  return hash32(column ^ Math.imul(row + 1, 19349663)) / 4294967296;
}

const F3 = 1 / 3;
const G3 = 1 / 6;
const EDGES = [
  [1, 1, 0],
  [-1, 1, 0],
  [1, -1, 0],
  [-1, -1, 0],
  [1, 0, 1],
  [-1, 0, 1],
  [1, 0, -1],
  [-1, 0, -1],
  [0, 1, 1],
  [0, -1, 1],
  [0, 1, -1],
  [0, -1, -1],
];

/** 3D simplex noise (after Gustavson), about -1..1, from a shuffled permutation table. */
export function createNoise3(random: Random): Noise3 {
  const source = Uint8Array.from({ length: 256 }, (_, index) => index);
  for (let i = 255; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const swap = source[i] ?? 0;
    source[i] = source[j] ?? 0;
    source[j] = swap;
  }
  const perm = new Uint16Array(512);
  const gx = new Float64Array(512);
  const gy = new Float64Array(512);
  const gz = new Float64Array(512);
  for (let i = 0; i < 512; i += 1) {
    const value = source[i & 255] ?? 0;
    const edge = EDGES[value % 12] ?? [0, 0, 0];
    perm[i] = value;
    gx[i] = edge[0] ?? 0;
    gy[i] = edge[1] ?? 0;
    gz[i] = edge[2] ?? 0;
  }
  const corner = (h: number, x: number, y: number, z: number): number => {
    let t = 0.6 - x * x - y * y - z * z;
    if (t < 0) return 0;
    t *= t;
    return t * t * ((gx[h] ?? 0) * x + (gy[h] ?? 0) * y + (gz[h] ?? 0) * z);
  };
  const at = (index: number): number => perm[index] ?? 0;

  return (x, y, z) => {
    const skew = (x + y + z) * F3;
    const i = Math.floor(x + skew);
    const j = Math.floor(y + skew);
    const k = Math.floor(z + skew);
    const unskew = (i + j + k) * G3;
    const x0 = x - i + unskew;
    const y0 = y - j + unskew;
    const z0 = z - k + unskew;
    // Which of the six tetrahedra the point sits in decides the middle two corners.
    let i1 = 0;
    let j1 = 0;
    let k1 = 0;
    let i2 = 0;
    let j2 = 0;
    let k2 = 0;
    if (x0 >= y0) {
      i2 = 1;
      if (y0 >= z0) {
        i1 = 1;
        j2 = 1;
      } else if (x0 >= z0) {
        i1 = 1;
        k2 = 1;
      } else {
        k1 = 1;
        k2 = 1;
      }
    } else {
      j2 = 1;
      if (y0 < z0) {
        k1 = 1;
        k2 = 1;
      } else if (x0 < z0) {
        j1 = 1;
        k2 = 1;
      } else {
        j1 = 1;
        i2 = 1;
      }
    }
    const ii = i & 255;
    const jj = j & 255;
    const kk = k & 255;
    return (
      32 *
      (corner(at(ii + at(jj + at(kk))), x0, y0, z0) +
        corner(at(ii + i1 + at(jj + j1 + at(kk + k1))), x0 - i1 + G3, y0 - j1 + G3, z0 - k1 + G3) +
        corner(
          at(ii + i2 + at(jj + j2 + at(kk + k2))),
          x0 - i2 + 2 * G3,
          y0 - j2 + 2 * G3,
          z0 - k2 + 2 * G3,
        ) +
        corner(
          at(ii + 1 + at(jj + 1 + at(kk + 1))),
          x0 - 1 + 3 * G3,
          y0 - 1 + 3 * G3,
          z0 - 1 + 3 * G3,
        ))
    );
  };
}

export function smoothstep(from: number, to: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/**
 * The field's brightness, 0..1, from its broad and fine octaves. Eased so half the
 * panel sits dim, a quarter nearly dark, and only the crests of the bands run bright.
 */
export function brightness(broad: number, fine: number): number {
  const shaped = smoothstep(-0.62, 0.85, broad * 0.74 + fine * 0.26);
  return shaped * Math.sqrt(shaped);
}

/** Noise units per CSS pixel for a panel of this size. */
export function bandScale(width: number, height: number): number {
  return 1 / Math.min(BAND[1], Math.max(BAND[0], Math.max(width, height) * 0.4));
}

/** The canvas and its cells for a box of this many CSS pixels; density caps at 2. */
export function gridSize(width: number, height: number, ratio: number): Grid {
  const dpr = Math.min(ratio || 1, 2);
  const tileWidth = Math.round(CELL_WIDTH * dpr);
  const tileHeight = Math.round(CELL_HEIGHT * dpr);
  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(height * dpr);
  return {
    dpr,
    width: pixelWidth,
    height: pixelHeight,
    tileWidth,
    tileHeight,
    cols: Math.ceil(pixelWidth / tileWidth),
    rows: Math.ceil(pixelHeight / tileHeight),
  };
}

/** The share of cells that hold a character: few where it is dark, most where bright. */
export function occupancy(field: number): number {
  return 0.08 + 0.4 * smoothstep(0, 0.06, field) + 0.34 * smoothstep(0.06, 0.5, field);
}

/** Blue in clusters: where the field is already bright and its fine octave pools. */
export function isBlue(field: number, fine: number, grain: number): boolean {
  return field > 0.4 && fine + (grain - 0.5) * 0.16 > 0.36;
}

/** Signed distance from a point to a rounded box: negative inside. */
export function boxDistance(x: number, y: number, box: QuietBox): number {
  const halfWidth = (box.right - box.left) / 2;
  const halfHeight = (box.bottom - box.top) / 2;
  const radius = Math.min(box.radius, halfWidth, halfHeight);
  const dx = Math.abs(x - (box.left + halfWidth)) - halfWidth + radius;
  const dy = Math.abs(y - (box.top + halfHeight)) - halfHeight + radius;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return outside + Math.min(Math.max(dx, dy), 0) - radius;
}

/** How much of the field may show at a point, 1 in the open, lower near quiet boxes. */
export function quietAt(x: number, y: number, boxes: readonly QuietBox[]): number {
  let quiet = 1;
  for (const box of boxes) {
    const distance = boxDistance(x, y, box);
    const allowed = box.floor + (1 - box.floor) * smoothstep(0, box.reach, distance);
    quiet = Math.min(quiet, distance < 0 && box.opaque ? 0 : allowed);
  }
  return quiet;
}

/**
 * A grain per cell, evenly spread over 0..1 but smooth down each column and loose
 * across, so what it decides (which cells hold a character, how bright they are) lines
 * up in short vertical runs, as streams do, rather than in rows of text. Every draw is
 * a hash of the cell, so a bigger grid keeps the order of the cells it already had.
 */
export function columnGrain(cols: number, rows: number, salt: number): Float32Array<ArrayBuffer> {
  const grain = new Float32Array(cols * rows);
  for (let col = 0; col < cols; col += 1) {
    const run = 3 + cellHash(col, 0, salt + 1) * 6;
    const phase = cellHash(col, 1, salt + 1) * run;
    for (let row = 0; row < rows; row += 1) {
      const along = (row + phase) / run;
      const knot = Math.floor(along);
      const from = cellHash(col, knot, salt + 2);
      const to = cellHash(col, knot + 1, salt + 2);
      const smooth = from + (to - from) * smoothstep(0, 1, along - knot);
      grain[row * cols + col] = smooth * 0.78 + cellHash(col, row, salt) * 0.22;
    }
  }
  // Blending flattens the spread toward the middle; ranking makes it even again.
  const order = Array.from(grain.keys()).sort((a, b) => (grain[a] ?? 0) - (grain[b] ?? 0));
  const even = new Float32Array(grain.length);
  order.forEach((cell, rank) => {
    even[cell] = rank / grain.length;
  });
  return even;
}

/** Alpha of a brightness step for an ink, eased so the dim end stays dim. */
export function stepAlpha(step: number, ink: typeof GRAY): number {
  return ink.low + (ink.high - ink.low) * (step / (LEVELS - 1)) ** ink.curve;
}

/** A character from two draws in 0..1: an index into LETTERS, or EMPTY. */
export function glyphFrom(blank: number, pick: number): number {
  if (blank < EMPTY_SHARE) return EMPTY;
  return PICKS[Math.floor(pick * PICKS.length)] ?? 0;
}

/** The faint mark a dim cell shows from a draw in 0..1: mostly none, then ".", "·", "-". */
export function dotFrom(pick: number): number {
  return pick < 0.5 ? EMPTY : LETTERS.length + (pick < 0.88 ? 0 : pick < 0.95 ? 1 : 2);
}

/** A fresh character for a cell a stream or the churn passes. */
function roll(random: Random): number {
  return glyphFrom(random(), random());
}

// The canvas: atlas, grid state, frame loop.

/** Elements the field hushes around; "opaque" ones hide the cells under them. */
const QUIET = "[data-field-quiet]";

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * Runs the field on a canvas that fills its panel, and returns a stop. The panel's own
 * background is the field's ground, so before the face loads, or without script, it
 * shows the same dark. Reduced motion, read live, holds one calm frame.
 */
export function mountField(canvas: HTMLCanvasElement, reducedMotion: MediaQueryList): () => void {
  const context = canvas.getContext("2d");
  if (!context) return () => {};
  const ctx = context;
  const host = canvas.parentElement;
  const noise = createNoise3(mulberry32(SEED));
  // Streams, churn and bars: seeded once, so a load always plays out the same way.
  const random = mulberry32(SEED + 1);
  const family = getComputedStyle(canvas).fontFamily || "monospace";

  let dpr = 1;
  let band = bandScale(0, 0);
  let cols = 0;
  let rows = 0;
  let tileWidth = 0;
  let tileHeight = 0;
  let atlas: HTMLCanvasElement | undefined;
  let ground = "";
  // Per cell: its character, static grain (does it hold one), tone and dot, how lit a
  // stream left it, and how quiet it must stay. Per column: a slight, fixed gain.
  let glyph = new Uint8Array(0);
  let grain = new Float32Array(0);
  let tone = new Float32Array(0);
  let dot = new Uint8Array(0);
  let gain = new Float32Array(0);
  let spark = new Float32Array(0);
  // The noise, sampled per cell. It moves a fraction of a pixel a frame, so each frame
  // refreshes every other row and a cold layout refreshes them all.
  let fieldAt = new Float32Array(0);
  let fineAt = new Float32Array(0);
  let cold = true;
  let parity = 0;
  // Which atlas tile each cell shows now; a frame redraws only the cells that change.
  let shown = new Uint16Array(0);
  let quiet = new Float32Array(0);
  // Per column: one stream's head row and speed in rows a second.
  let head = new Float32Array(0);
  let speed = new Float32Array(0);
  // Redaction bars: row, first column, length, tile, and age in seconds (negative: idle).
  const barRow = new Int32Array(REDACTIONS);
  const barCol = new Int32Array(REDACTIONS);
  const barLength = new Int32Array(REDACTIONS);
  const barTile = new Int32Array(REDACTIONS);
  const barAge = new Float32Array(REDACTIONS);
  let nextBar = 0;

  let time = 0;
  let last = 0;
  let frame = 0;
  let onscreen = true;
  // Nothing is drawn until the mono face has loaded, so no fallback glyph ever shows.
  let ready = false;
  let mounted = true;
  // A new canvas size or density rebuilds the grid; a moved card only re-measures the calm.
  let stale = true;
  let shifted = false;
  // A move to a screen of another density changes no size, so the density is watched too.
  let density: MediaQueryList | undefined;

  /**
   * Every glyph at every step in both inks, one row per step, drawn once, plus a blank
   * column. Tiles are opaque, the ground baked in, so a cell that changes is one image
   * copy over the old one, with nothing to clear first.
   */
  function buildAtlas(): void {
    const sheet = document.createElement("canvas");
    sheet.width = (GLYPHS.length + 2) * tileWidth;
    sheet.height = ROWS * tileHeight;
    const s = sheet.getContext("2d");
    if (!s) return;
    ground = token("--site-field");
    s.fillStyle = ground;
    s.fillRect(0, 0, sheet.width, sheet.height);
    s.font = `400 ${FONT_SIZE * dpr}px ${family}`;
    s.textAlign = "center";
    s.textBaseline = "middle";
    const inks: [string, typeof GRAY][] = [
      [token("--site-paper"), GRAY],
      [token("--site-research"), BLUE],
    ];
    inks.forEach(([color, ink], tint) => {
      s.fillStyle = color;
      for (let step = 0; step < LEVELS; step += 1) {
        s.globalAlpha = stepAlpha(step, ink);
        const y = (tint * LEVELS + step) * tileHeight + tileHeight / 2;
        for (let index = 0; index < GLYPHS.length; index += 1) {
          s.fillText(GLYPHS[index] ?? "", index * tileWidth + tileWidth / 2, y);
        }
      }
    });
    // Bars span the whole cell, so a run of them reads as one stroke.
    s.fillStyle = token("--site-paper");
    const barTop = Math.round(tileHeight * 0.3);
    const barHeight = tileHeight - barTop * 2;
    for (let step = 0; step < LEVELS; step += 1) {
      s.globalAlpha = stepAlpha(step, GRAY);
      s.fillRect((GLYPHS.length + 1) * tileWidth, step * tileHeight + barTop, tileWidth, barHeight);
    }
    atlas = sheet;
    cold = true;
  }

  /**
   * The quiet boxes, read from the page: the card is opaque, the words are not. Words
   * are measured by their ink, not their box, so a centered caption calms only the
   * stretch it covers.
   */
  function measureQuiet(): void {
    const origin = canvas.getBoundingClientRect();
    const boxes: QuietBox[] = [];
    const range = document.createRange();
    for (const element of host?.querySelectorAll<HTMLElement>(QUIET) ?? []) {
      const opaque = element.dataset.fieldQuiet === "opaque";
      range.selectNodeContents(element);
      const rect = opaque ? element.getBoundingClientRect() : range.getBoundingClientRect();
      const pad = opaque ? 0 : 8;
      boxes.push({
        left: rect.left - origin.left - pad,
        top: rect.top - origin.top - pad,
        right: rect.right - origin.left + pad,
        bottom: rect.bottom - origin.top + pad,
        radius: opaque ? Number.parseFloat(getComputedStyle(element).borderRadius) || 0 : 8,
        floor: opaque ? 0.3 : 0.04,
        reach: opaque ? 48 : 44,
        opaque,
      });
    }
    quiet = new Float32Array(cols * rows);
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const x = ((col + 0.5) * tileWidth) / dpr;
        const y = ((row + 0.5) * tileHeight) / dpr;
        quiet[row * cols + col] = quietAt(x, y, boxes);
      }
    }
  }

  function layout(): void {
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const grid = gridSize(rect.width, rect.height, window.devicePixelRatio);
    const first = cols === 0;
    const before = { cols, rows, glyph, spark, head, speed };
    dpr = grid.dpr;
    band = bandScale(rect.width, rect.height);
    canvas.width = grid.width;
    canvas.height = grid.height;
    tileWidth = grid.tileWidth;
    tileHeight = grid.tileHeight;
    cols = grid.cols;
    rows = grid.rows;
    const cells = cols * rows;
    // The texture belongs to each cell's place, so a new size keeps what was there.
    glyph = new Uint8Array(cells);
    dot = new Uint8Array(cells);
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const i = row * cols + col;
        glyph[i] = glyphFrom(cellHash(col, row, SALT.blank), cellHash(col, row, SALT.pick));
        dot[i] = dotFrom(cellHash(col, row, SALT.dot));
      }
    }
    grain = columnGrain(cols, rows, SALT.grain);
    tone = columnGrain(cols, rows, SALT.tone);
    gain = Float32Array.from(
      { length: cols },
      (_, col) => 0.72 + cellHash(col, 0, SALT.gain) * 0.5,
    );
    spark = new Float32Array(cells);
    shown = new Uint16Array(cells);
    fieldAt = new Float32Array(cells);
    fineAt = new Float32Array(cells);
    cold = true;
    head = Float32Array.from({ length: cols }, () => (random() * 2 - 1) * rows);
    speed = Float32Array.from({ length: cols }, () => pace());
    // What streams and churn have done so far carries over wherever the grids overlap.
    for (let col = 0; col < Math.min(cols, before.cols); col += 1) {
      head[col] = before.head[col] ?? 0;
      speed[col] = before.speed[col] ?? 0;
      for (let row = 0; row < Math.min(rows, before.rows); row += 1) {
        glyph[row * cols + col] = before.glyph[row * before.cols + col] ?? EMPTY;
        spark[row * cols + col] = before.spark[row * before.cols + col] ?? 0;
      }
    }
    barAge.fill(-1);
    nextBar = REDACT_GAP[0];
    buildAtlas();
    measureQuiet();
    // Let the streams run a little first, so the field opens with tails already on it.
    if (first && !reducedMotion.matches) for (let step = 0; step < 60; step += 1) advance(1 / 30);
    density?.removeEventListener("change", resized);
    density = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    density.addEventListener("change", resized);
    stale = false;
  }

  function pace(): number {
    return STREAM_SPEED[0] + random() * (STREAM_SPEED[1] - STREAM_SPEED[0]);
  }

  /** Moves streams and churn on by dt seconds; tails fade with time, not with frames. */
  function advance(dt: number): void {
    time += dt;
    const fade = Math.exp(-dt / TAIL_SECONDS);
    for (let i = 0; i < spark.length; i += 1) {
      const value = (spark[i] ?? 0) * fade;
      spark[i] = value < 0.01 ? 0 : value;
    }
    for (let col = 0; col < cols; col += 1) {
      const from = Math.floor(head[col] ?? 0);
      const to = (head[col] ?? 0) + (speed[col] ?? 0) * dt;
      // Each row the head enters gets a new character and lights up.
      for (let row = Math.max(0, from + 1); row <= Math.min(rows - 1, Math.floor(to)); row += 1) {
        const i = row * cols + col;
        glyph[i] = roll(random);
        spark[i] = 1;
      }
      if (to > rows + 4) {
        // A long, uneven gap before the next stream in this column keeps them sparse.
        head[col] = -4 - random() * rows;
        speed[col] = pace();
      } else head[col] = to;
    }
    const churn = Math.round(glyph.length * CHURN * dt);
    for (let n = 0; n < churn; n += 1) {
      glyph[Math.floor(random() * glyph.length)] = roll(random);
    }
    nextBar -= dt;
    for (let bar = 0; bar < REDACTIONS; bar += 1) {
      const age = barAge[bar] ?? -1;
      if (age < 0) {
        if (nextBar <= 0 && strike(bar)) {
          nextBar = REDACT_GAP[0] + random() * (REDACT_GAP[1] - REDACT_GAP[0]);
        }
        continue;
      }
      const length = barLength[bar] ?? 0;
      const drawn = length * REDACT_CELL;
      // Once the bar covers the run, the characters under it change.
      if (age < drawn && age + dt >= drawn) {
        const start = (barRow[bar] ?? 0) * cols + (barCol[bar] ?? 0);
        for (let k = 0; k < length; k += 1) glyph[start + k] = roll(random);
      }
      barAge[bar] = age + dt > drawn * 2 + REDACT_HOLD ? -1 : age + dt;
    }
  }

  /** Places a bar on a bright, open run, if one turns up in a few tries. */
  function strike(bar: number): boolean {
    const length = 3 + Math.floor(random() * 6);
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const row = Math.floor(random() * rows);
      const col = Math.floor(random() * Math.max(1, cols - length));
      const first = row * cols + col;
      const end = first + length - 1;
      if (Math.min(fieldAt[first] ?? 0, fieldAt[end] ?? 0) < 0.42) continue;
      if (Math.min(quiet[first] ?? 0, quiet[end] ?? 0) < 1) continue;
      let taken = false;
      for (let other = 0; other < REDACTIONS; other += 1) {
        if ((barAge[other] ?? -1) >= 0 && barRow[other] === row) taken = true;
      }
      if (taken) continue;
      barRow[bar] = row;
      barCol[bar] = col;
      barLength[bar] = length;
      // One tone for the whole bar, as bright as the band it sits in, never loud.
      const level = ((fieldAt[first] ?? 0) + (fieldAt[end] ?? 0)) / 2;
      barTile[bar] = BAR + Math.min(7, Math.max(3, Math.round(level * 0.85 * (LEVELS - 1))));
      barAge[bar] = 0;
      return true;
    }
    return false;
  }

  /** The bar tile covering this cell now, or BLANK: bars draw on, then lift, left to right. */
  function redacted(row: number, col: number): number {
    for (let bar = 0; bar < REDACTIONS; bar += 1) {
      const age = barAge[bar] ?? -1;
      if (age < 0 || barRow[bar] !== row) continue;
      const k = col - (barCol[bar] ?? 0);
      const length = barLength[bar] ?? 0;
      if (k < 0 || k >= length) continue;
      const lifted = (age - length * REDACT_CELL - REDACT_HOLD) / REDACT_CELL;
      if (k < age / REDACT_CELL && k >= lifted) return barTile[bar] ?? BLANK;
    }
    return BLANK;
  }

  function draw(): void {
    if (!atlas) return;
    const sheet = atlas;
    if (cold) {
      // A fresh grid or atlas: paint the ground once and forget what each cell showed.
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.fillStyle = ground;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      shown.fill(BLANK);
    }
    const shiftX = time * DRIFT;
    const shiftY = -time * DRIFT * 0.6;
    const depth = time * EVOLVE;
    parity ^= 1;
    for (let row = 0; row < rows; row += 1) {
      const y = row * CELL_HEIGHT;
      const dy = row * tileHeight;
      const fresh = cold || (row & 1) === parity;
      for (let col = 0; col < cols; col += 1) {
        const i = row * cols + col;
        const calm = quiet[i] ?? 1;
        if (calm === 0) continue;
        if (fresh) {
          const x = col * CELL_WIDTH;
          const broad = noise(x * band + shiftX, y * band + shiftY, depth);
          const detail = noise(
            x * band * FINE - shiftY * 2,
            y * band * FINE + shiftX,
            depth * 1.6 + 9.5,
          );
          fieldAt[i] = brightness(broad, detail);
          fineAt[i] = detail;
        }
        const field = fieldAt[i] ?? 0;
        const fine = fineAt[i] ?? 0;
        const own = grain[i] ?? 0;
        // A stream shows only where the field is awake: it fills the cells it passes and
        // lifts them, so bright bands read as slow vertical runs.
        const lit = (spark[i] ?? 0) * smoothstep(0.12, 0.55, field);
        const level =
          Math.min(1, field * (0.45 + 0.75 * (tone[i] ?? 0)) * (gain[col] ?? 1) + lit * 0.5) * calm;
        let index = glyph[i] ?? EMPTY;
        if (own > occupancy(field) && lit < 0.25) {
          // Cells without a character show a faint dot, or nothing where the field sleeps.
          index = field < 0.015 || calm < 0.5 ? EMPTY : (dot[i] ?? EMPTY);
        }
        let tile = REDACTIONS > 0 ? redacted(row, col) : BLANK;
        if (tile === BLANK && index !== EMPTY) {
          const step = index >= LETTERS.length ? 0 : Math.round(level * (LEVELS - 1));
          // Right behind the words on top, even the faintest step is too much.
          if (step > 0 || calm >= 0.35) {
            tile = index * ROWS + (isBlue(field, fine, own) ? LEVELS : 0) + step;
          }
        }
        if (tile === shown[i]) continue;
        shown[i] = tile;
        const column = Math.floor(tile / ROWS);
        ctx.drawImage(
          sheet,
          column * tileWidth,
          (tile - column * ROWS) * tileHeight,
          tileWidth,
          tileHeight,
          col * tileWidth,
          dy,
          tileWidth,
          tileHeight,
        );
      }
    }
    cold = false;
  }

  function tick(now: number): void {
    frame = requestAnimationFrame(tick);
    if (now - last < FRAME_MS - 2) return;
    // A long gap (a hidden tab, a scroll away) resumes where it left off.
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    refresh();
    advance(dt);
    draw();
  }

  function update(): void {
    const running = ready && onscreen && !document.hidden && !reducedMotion.matches;
    if (running && !frame) {
      last = performance.now();
      frame = requestAnimationFrame(tick);
    } else if (!running && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }

  function refresh(): void {
    if (stale) layout();
    else if (shifted) measureQuiet();
    shifted = false;
  }

  /** One calm frame now, for reduced motion and while the field is paused. */
  function still(): void {
    if (!ready) return;
    refresh();
    draw();
  }

  function resized(): void {
    stale = true;
    if (!frame) still();
  }

  /** Reduced motion turned on mid-run settles to a frame like the one it opens on. */
  function motionChanged(): void {
    if (reducedMotion.matches) {
      barAge.fill(-1);
      spark.fill(0);
    }
    update();
    if (!frame) still();
  }

  const resize = new ResizeObserver((entries) => {
    if (entries.some((entry) => entry.target === canvas)) stale = true;
    else shifted = true;
    if (!frame) still();
  });
  resize.observe(canvas);
  // The card's height changes with its prompt; the calm around it follows.
  for (const element of host?.querySelectorAll<HTMLElement>(QUIET) ?? []) resize.observe(element);

  const visibility = new IntersectionObserver((entries) => {
    onscreen = entries.some((entry) => entry.isIntersecting);
    update();
  });
  visibility.observe(canvas);

  document.addEventListener("visibilitychange", update);
  reducedMotion.addEventListener("change", motionChanged);

  // The atlas is typed in the page's mono face, so the first frame waits for it, then
  // fades in over the panel's matching ground.
  void document.fonts
    .load(`400 ${FONT_SIZE}px ${family}`)
    .catch(() => [])
    .then(() => {
      if (!mounted) return;
      ready = true;
      still();
      if (!reducedMotion.matches) {
        canvas.animate({ opacity: [0, 1] }, { duration: FADE_MS, easing: "ease-out" });
      }
      update();
    });

  return () => {
    mounted = false;
    cancelAnimationFrame(frame);
    frame = 0;
    resize.disconnect();
    visibility.disconnect();
    density?.removeEventListener("change", resized);
    document.removeEventListener("visibilitychange", update);
    reducedMotion.removeEventListener("change", motionChanged);
  };
}
