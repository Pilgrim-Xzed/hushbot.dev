import { createUniqueId, For } from "solid-js";

/** A hand-drawn glyph: its name, the box its paths occupy, and the paths. */
type Glyph = readonly [name: string, width: number, height: number, paths: readonly string[]];

const glyphs: readonly Glyph[] = [
  [
    "hush",
    38,
    38,
    [
      "M5 3 28 2l8 8 .5 19c0 3-2 5-5 5L5 35c-3 0-5-2-5-5L.5 8C.5 5 2 3 5 3Z",
      "m28 2 .5 8 7.5.5M8.5 14.5l.2 4m15.8-4.5.2 4M15 23c2.5 3 5 3 7-.5M4.5 29l.1 1.5 5.5.2",
      "m10 35-1 4m17-5 1.5 4M0 20l-3 2m40-4 3 2",
    ],
  ],
  [
    "chat",
    40,
    36,
    [
      "M7 2C2 2 0 6 .5 11l1 12c.5 4 3 6 7 6l3 .1-1 7 9-7 13-.8c4-.3 7-3 7-7l-1-12c-.5-5-3-7-8-7Z",
      "m10 12 18-.6M11 18l11-.2",
    ],
  ],
  [
    "plane",
    40,
    36,
    ["m1 12 38-11-9 32-10-12-10 5 1-10Z", "M11 16 39 1 20 21m-10 5 5-10", "m3 29-3 3m8 1-4 4"],
  ],
  [
    "lock",
    28,
    38,
    [
      "M6 14 5.7 9C5.2-1 22-2 22 8.5l.2 5.2M2 15l24-1 1 20c0 2-1 3-3 3L4 38c-2 0-3-1-3-3Z",
      "M16 25a2.5 2.5 0 1 0-4 2l-.4 4 4-.1-.5-4a3 3 0 0 0 .9-1.9Z",
      "m5 32 .1 2 4 .1",
    ],
  ],
  [
    "plant",
    32,
    44,
    [
      "m7 29 23-1-4 16-14 .5ZM18 29C16 18 20 9 18 1M17 16C8 17 2 10 3 5c8 0 13 3 14 11ZM19 22c0-9 5-15 13-15 1 8-4 14-13 15Z",
      "m13 33 1.5 7m9-9-1.5 7M8 10l8 5m6 3 5-6",
    ],
  ],
  [
    "tabs",
    40,
    34,
    [
      "m8 1 31 1 .5 26-5 .2M5 6l29 .5L34 34 1 33 2 6Zm-3 8 31 1",
      "M7 10h.2m4.8 0h.2m4.8 0h.2M8 22l5-3 4 3-5 4Zm15-1 5 .2m-6 5 6 .2",
    ],
  ],
  [
    "laptop",
    44,
    32,
    [
      "m7 2 29-1 1 23-31 1Zm-1 23-6 7 43-1-6-7M11 6l21-.5.4 14-21 .5Z",
      "m17 28 10-.3M17 12l-3 2 3 2m9-5 3 2-3 2",
    ],
  ],
  [
    "key",
    40,
    20,
    [
      "M16 7c-3-9-17-7-16 2 0 9 12 13 16 4l23 1 .5-6-8-.3-.4 4-5-.2.2-3.8Z",
      "M8 6C3 5 3 12 8 12s5-7 0-6Z",
    ],
  ],
  [
    "clip",
    18,
    36,
    [
      "m5 27 .4-20c.2-8 13-8 12.8.4l-.5 23c-.2 11-18 10-17.7-.5L.5 10m5 16 .3-17c.1-3 6-3 5.9.1l-.5 20c-.1 4-6.5 4-6.2-2.1Z",
    ],
  ],
  ["note", 37, 32, ["m1 3 32-3 4 29-33 3ZM2 4l18 12L33 1M4 32l10-14m13-3 9 13", "m11 5 9-1"]],
  ["leaf", 26, 36, ["M4 28C-6 13 3 1 25 0c4 20-4 34-21 28Zm-3 8 18-28M7 23l-1-9m6 3 8-2"]],
  ["star", 23, 24, ["m11 0 3 8 9 1-7 5 1 10-7-6-8 5 3-9-6-6 9 .1Z"]],
  [
    "orbit",
    38,
    26,
    [
      "M11 7C13-2 29 0 30 11c2 12-13 18-20 10C4 15 6 9 11 7Z",
      "M8 9C-5 13-2 23 13 22c14-1 27-9 23-14-2-3-5-2-8-1M18 6l3-1m-2 17 3-1",
    ],
  ],
  [
    "cloud",
    34,
    32,
    ["M7 22C-3 23-3 9 5 8 3-4 23-3 24 7c12-4 16 12 6 14Z", "m10 28-1 4m9-5-1 5m9-6-1 4"],
  ],
  [
    "bulb",
    24,
    40,
    [
      "M12 1C5 1 1 6 1 12c0 5 4 7 5 12l.3 4 12-.4.4-4c1-5 5-7 5-11.5C23.7 6 19 1 12 1Z",
      "m6.5 31 11.5-.3M7 35l10-.2m-7 4 4-.1",
      "m9 21 3-6 3 6",
    ],
  ],
  [
    "heart",
    28,
    30,
    [
      "M14 29C4 21 .5 16 .5 10 .5 4 4 1 8 1c3 0 5 2 6 4 1-2 3-4 6-4 4 0 7.5 3 7.5 9 0 6-4 11-13.5 19Z",
      "M5 9c0-2 1-4 3-4",
    ],
  ],
  [
    "lens",
    34,
    36,
    ["M12 1C6 1 1 6 1 12s5 11 11 11 11-5 11-11S18 1 12 1Z", "m20 20 12 13", "M7 8c1-2 3-3 5-3"],
  ],
  [
    "mug",
    34,
    38,
    [
      "M2 8 24 7.5l-1 25c0 2-1 3-3 3L6 36c-2 0-3-1-3-3Z",
      "M24 13c6-1 9 2 8 7s-5 6-9 5",
      "M9 4 8 .5m6 3.5 1-3.5",
      "m6 31 14-.3",
    ],
  ],
  ["pencil", 38, 38, ["M4 28 28 3c2-2 5-2 7 0s2 5 0 7L11 35l-8 1Z", "m6 28 5 6M24 7l7 7"]],
  [
    "calendar",
    38,
    36,
    [
      "M3 5l32-.5.5 29-32 .5Z",
      "M3 13l32-.4",
      "M10 1l.2 7m15-7.3.2 7",
      "M9 19h.3m6-.2h.3m6-.2h.3M9 25h.3m6-.2h.3",
    ],
  ],
  [
    "globe",
    36,
    36,
    [
      "M18 1C9 1 2 8 2 17s7 16 16 16 16-7 16-16S27 1 18 1Z",
      "M18 1c-5 4-7 10-7 16s2 12 7 16c5-4 7-10 7-16S23 5 18 1Z",
      "M3 13l30-.5M3 22l30-.5",
    ],
  ],
  ["bell", 32, 38, ["M6 25C7 15 6 5 16 4s10 11 10 21l3 5L3 31Z", "M12 32c1 3 7 3 8 0M16 1v3"]],
  [
    "rocket",
    28,
    42,
    [
      "M12 2c6 6 8 14 6 24L7 27C4 16 6 8 12 2Z",
      "M8 17l-6 6 .5 7 5-4m11-9 6 6-.5 7-5-4",
      "M10 31c1 4 3 6 2 9m4-9c-1 4-3 6-2 9",
      "M12 10c-2 0-2 4 0 4s2-4 0-4Z",
    ],
  ],
  [
    "bot",
    34,
    34,
    [
      "M4 10 30 9.5l.5 22L4.5 32Z",
      "M9 18h.3m11-.2h.3M11 25c3 2 6 2 9 0",
      "M17 10V4m-3-1c0-4 6-4 6 0s-6 4-6 0Z",
      "M0 16l4 .5v8L0 25m34-9-4 .5v8l4 .5",
    ],
  ],
  ["folder", 38, 34, ["M1 5 14 4l3 4 20-.5 1 24L2 32Z", "M2 12l35-.5"]],
  [
    "clock",
    34,
    34,
    [
      "M17 1C8 1 1 8 1 17s7 16 16 16 16-7 16-16S26 1 17 1Z",
      "M17 7v10l6 4",
      "M17 29v2M5 17h2m22 0h2",
    ],
  ],
  [
    "pin",
    28,
    40,
    [
      "M14 39C6 27 1 22 1 14 1 6 7 1 14 1s13 5 13 13c0 8-5 13-13 25Z",
      "M14 9c-3 0-5 2-5 5s2 5 5 5 5-2 5-5-2-5-5-5Z",
    ],
  ],
  [
    "headphones",
    36,
    36,
    ["M3 24C2 10 8 2 18 2s16 8 15 22", "M3 24l6-1 1 11-6 1Zm30 0-6-1-1 11 6 1Z"],
  ],
  [
    "camera",
    38,
    34,
    [
      "M2 10l9-.5 3-5 10-.3 3 5 9 .3.5 22L2.5 32Z",
      "M18 13c-4 0-6 3-6 6s2 6 6 6 6-3 6-6-2-6-6-6Z",
      "M29 14h.3",
    ],
  ],
  [
    "sun",
    34,
    34,
    [
      "M16 7C11 7 7 11 7 17s4 10 10 10 10-5 10-10S22 7 16 7Z",
      "M17 0v4M17 30v4M0 17h4M30 17h4M5 5l3 3M26 26l3 3M29 5l-3 3M8 26l-3 3",
      "M13 19c2 2 5 2 7 0M13 14h.3m6-.2h.3",
    ],
  ],
  [
    "moon",
    30,
    32,
    ["M20 2C12 4 8 11 10 19s9 12 17 10c-6 7-17 6-22-1S2 10 11 3c3-2 6-2 9-1Z", "M22 6h.3m4 6h.3"],
  ],
];

/** Small marks that fill the gaps between glyphs. */
const marks: readonly Glyph[] = [
  ["dot", 3, 3, ["M1.3 0a1.3 1.3 0 1 0 .01 0Z"]],
  ["ring", 5, 5, ["M2.4 0a2.4 2.4 0 1 0 .01 0Z"]],
  ["sparkle", 10, 10, ["m5 0 1.3 3.7L10 5 6.3 6.3 5 10 3.7 6.3 0 5l3.7-1.3Z"]],
  ["triangle", 10, 8, ["M0 8 5 0l5 8Z"]],
  ["squiggle", 12, 6, ["M0 3c2-4 4-4 6 0s4 4 6 0"]],
  ["tick", 9, 7, ["m0 4 3 3 6-7"]],
  ["plus", 8, 8, ["M4 0v8M0 4h8"]],
  [
    "mini-heart",
    10,
    9,
    ["M5 9C1 6 0 4 0 3c0-2 1-3 2.5-3C4 0 5 1 5 2c0-1 1-2 2.5-2C9 0 10 1 10 3c0 1-1 3-5 6Z"],
  ],
  ["dashes", 6, 4, ["m0 0 2 4m2-4 2 4"]],
  ["square", 7, 7, ["M0 0h7v7H0Z"]],
];

/** One glyph per cell, rows staggered by half a cell; the tile is nine cells square. */
const CELL = 48;
const SIDE = 9;
const TILE = CELL * SIDE;

type Placement = readonly [name: string, transform: string];

/** Deterministic PRNG so every render (and test) lays the tile out identically. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const round = (n: number) => Math.round(n * 10) / 10;

/** The glyph's placement, repeated across any tile edge it crosses so the pattern tiles seamlessly. */
function placements(
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
  angle: number,
  scale: number,
): Placement[] {
  const out: Placement[] = [];
  for (const dx of x + w + 12 > TILE ? [0, -TILE] : [0]) {
    for (const dy of y + h + 12 > TILE ? [0, -TILE] : [0]) {
      out.push([
        name,
        `translate(${round(x + dx)} ${round(y + dy)}) rotate(${angle} ${round(w / 2)} ${round(h / 2)}) scale(${scale})`,
      ]);
    }
  }
  return out;
}

function layTile(): { doodles: Placement[]; fillers: Placement[] } {
  const rand = mulberry32(2026);
  const doodles: Placement[] = [];
  const fillers: Placement[] = [];
  // Deal from a shuffled deck so a glyph never repeats until every other one has appeared.
  let deck: Glyph[] = [];
  const deal = () => {
    if (deck.length === 0) deck = shuffled(glyphs, rand);
    return deck.pop()!;
  };
  const mark = (x: number, y: number) => {
    const [name, w, h] = marks[Math.floor(rand() * marks.length)]!;
    fillers.push(
      ...placements(name, x + rand() * 3, y + rand() * 3, w, h, Math.round(rand() * 360), 1),
    );
  };
  for (let row = 0; row < SIDE; row++) {
    for (let col = 0; col < SIDE; col++) {
      const [name, w, h] = deal();
      const scale = round(1 + rand() * 0.3);
      const bw = w * scale;
      const bh = h * scale;
      const cellX = col * CELL + (row % 2 ? CELL / 2 : 0);
      const cellY = row * CELL;
      // Slide the glyph within its cell's slack; a glyph wider than the cell is centred.
      const px = rand();
      const py = rand();
      const x = cellX + (CELL - bw) * (bw < CELL ? px : 0.5);
      const y = cellY + (CELL - bh) * (bh < CELL ? py : 0.5);
      doodles.push(...placements(name, x, y, w, h, Math.round((rand() - 0.5) * 44), scale));
      // Marks go in the corner the glyph slid away from, sometimes both corners on that side.
      const farX = px < 0.5 ? cellX + CELL - 10 : cellX + 2;
      const nearX = px < 0.5 ? cellX + 2 : cellX + CELL - 10;
      const markY = py < 0.5 ? cellY + CELL - 10 : cellY + 2;
      mark(farX, markY);
      if (rand() < 0.6) mark(nearX, markY);
    }
  }
  return { doodles, fillers };
}

const tile = layTile();

/** A hand-drawn tile, rendered locally with no image request or animation. */
export function ChatWallpaper() {
  const id = createUniqueId();
  const patternId = `${id}-wallpaper`;

  return (
    <svg
      class="chat-wallpaper"
      width="100%"
      height="100%"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      // Solid's SVG typings omit `focusable`; the spread still sets the attribute as before.
      {...{ focusable: "false" }}
    >
      <defs>
        <For each={[...glyphs, ...marks]}>
          {([name, , , paths]) => (
            <g id={`${id}-${name}`}>
              <For each={paths}>{(d) => <path d={d} />}</For>
            </g>
          )}
        </For>
        <pattern id={patternId} width={TILE} height={TILE} patternUnits="userSpaceOnUse">
          <g
            fill="none"
            stroke="currentColor"
            stroke-width="1.35"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <For each={tile.doodles}>
              {([name, transform]) => <use href={`#${id}-${name}`} transform={transform} />}
            </For>
            <For each={tile.fillers}>
              {([name, transform]) => <use href={`#${id}-${name}`} transform={transform} />}
            </For>
          </g>
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${patternId})`} stroke="none" />
    </svg>
  );
}
