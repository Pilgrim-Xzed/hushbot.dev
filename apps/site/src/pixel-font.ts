/**
 * A five-row display face cut on the app icon's grid: square cells, with only the
 * glyph's outer corners stepped in by one pixel, like the H mark. Rendered to inline
 * SVG at build time, so the page ships no font file and makes no font request.
 */
const GLYPHS: Record<string, readonly string[]> = {
  A: ["#####", "#...#", "#####", "#...#", "#...#"],
  B: ["####.", "#...#", "####.", "#...#", "####."],
  C: ["#####", "#....", "#....", "#....", "#####"],
  D: ["####.", "#...#", "#...#", "#...#", "####."],
  E: ["####", "#...", "###.", "#...", "####"],
  F: ["####", "#...", "###.", "#...", "#..."],
  G: ["#####", "#....", "#.###", "#...#", "#####"],
  H: ["#...#", "#...#", "#####", "#...#", "#...#"],
  I: ["###", ".#.", ".#.", ".#.", "###"],
  J: ["....#", "....#", "....#", "#...#", "#####"],
  K: ["#...#", "#..#.", "####.", "#...#", "#...#"],
  L: ["#...", "#...", "#...", "#...", "####"],
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#"],
  O: ["#####", "#...#", "#...#", "#...#", "#####"],
  P: ["#####", "#...#", "#####", "#....", "#...."],
  R: ["#####", "#...#", "####.", "#...#", "#...#"],
  S: ["#####", "#....", "#####", "....#", "#####"],
  T: ["#####", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", "#####"],
  V: ["#...#", "#...#", "#...#", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#.#.#", "##.##", "#...#"],
  X: ["#...#", ".#.#.", "..#..", ".#.#.", "#...#"],
  Y: ["#...#", "#...#", ".###.", "..#..", "..#.."],
  " ": ["..", "..", "..", "..", ".."],
};

const ROWS = 5;
/** Viewbox units per cell; the corner step is one unit, a fifth of a cell. */
const CELL = 5;
/** Rows overlap slightly so scaled edges never show hairline seams. */
const SEAM = 0.06;

function runPath(
  x: number,
  y: number,
  w: number,
  h: number,
  corners: { tl: boolean; tr: boolean; br: boolean; bl: boolean },
): string {
  let d = corners.tl ? `M${x} ${y + 1}H${x + 1}V${y}` : `M${x} ${y}`;
  d += corners.tr ? `H${x + w - 1}V${y + 1}H${x + w}` : `H${x + w}`;
  d += corners.br ? `V${y + h - 1}H${x + w - 1}V${y + h}` : `V${y + h}`;
  d += corners.bl ? `H${x + 1}V${y + h - 1}H${x}` : `H${x}`;
  return `${d}Z`;
}

/** Pixel-face SVG markup for `text`; unknown characters are dropped. */
export function pixelSvg(text: string): string {
  const glyphs = [...text.toUpperCase()]
    .map((char) => GLYPHS[char])
    .filter((glyph): glyph is readonly string[] => glyph !== undefined);
  let originX = 0;
  let d = "";
  for (const glyph of glyphs) {
    const width = glyph[0]?.length ?? 0;
    glyph.forEach((row, r) => {
      let c = 0;
      while (c < width) {
        if (row[c] !== "#") {
          c += 1;
          continue;
        }
        const start = c;
        while (row[c] === "#") c += 1;
        const top = r === 0;
        const bottom = r === ROWS - 1;
        const left = start === 0;
        const right = c === width;
        d += runPath(
          (originX + start) * CELL,
          r * CELL,
          (c - start) * CELL,
          CELL + (bottom ? 0 : SEAM),
          { tl: top && left, tr: top && right, br: bottom && right, bl: bottom && left },
        );
      }
    });
    originX += width + 1;
  }
  const viewWidth = Math.max(0, originX - 1) * CELL;
  return `<svg class="pixel-text" viewBox="0 0 ${viewWidth} ${ROWS * CELL}" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
}
