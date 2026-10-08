/**
 * HUSH as a living pixel sprite. The character art is sampled into a dense grid of
 * gapped pixels in its own palette. It assembles on load, bobs now and then, frays into pixels that
 * drift off to the right, and when you come close it tries to peek: a shake against
 * the blindfold, then two pixel tears in tear blue. Nothing leaves the page.
 */

type Cell = {
  col: number;
  row: number;
  color: string;
  dark: boolean;
  /** Intro: where the pixel flies in from, in cells, and when it starts. */
  fromX: number;
  fromY: number;
  delay: number;
};

/** A drifting pixel; position in cells relative to the sprite's origin. */
type Mote = { x: number; y: number; vx: number; vy: number; scale: number; color?: string };

type Tear = { col: number; y: number; vy: number; born: number };

type Layout = {
  width: number;
  height: number;
  dpr: number;
  size: number;
  originX: number;
  originY: number;
};

const COLUMNS = 96;
/** Motion distances are tuned on a 40-column sprite; this keeps them the same on screen. */
const SCALE = COLUMNS / 40;
/** Head bob and shake move in whole steps of this many cells. */
const STEP = Math.round(SCALE);
const LEVELS = 6;
const INTRO_MS = 1300;
const PEEK_MS = 1500;

const easeOut = (t: number) => 1 - (1 - t) ** 3;

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function mountPixelPet(canvas: HTMLCanvasElement, src: string, stage: HTMLElement): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const ctx = context;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  let rows = 0;
  let cells: Cell[] = [];
  let edges: number[] = [];
  let neck = 0;
  let feet: [number, number] = [0, 0];
  let eyes: [number, number] = [0, 0];
  let tearRow = 0;
  let layout: Layout | undefined;
  let motes: Mote[] = [];
  let tears: Tear[] = [];
  let palette = { ground: "", tear: "", mote: "" };

  let introStart = still ? Number.NEGATIVE_INFINITY : -1;
  let bobStart = Number.NEGATIVE_INFINITY;
  let nextBob = 0;
  let peekStart = Number.NEGATIVE_INFINITY;
  let lastTime = 0;
  let frame = 0;
  let visible = true;

  const image = new Image();
  image.decoding = "async";
  image.src = src;

  function sample(): void {
    rows = Math.round((COLUMNS * image.naturalHeight) / image.naturalWidth);
    const sampler = document.createElement("canvas");
    sampler.width = COLUMNS;
    sampler.height = rows;
    const s = sampler.getContext("2d", { willReadFrequently: true });
    if (!s) return;
    s.imageSmoothingQuality = "high";
    s.drawImage(image, 0, 0, COLUMNS, rows);
    const { data } = s.getImageData(0, 0, COLUMNS, rows);

    cells = [];
    edges = Array.from({ length: rows }, () => -1);
    const counts = Array.from({ length: rows }, () => 0);
    const darks = Array.from({ length: rows }, () => 0);
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < COLUMNS; col += 1) {
        const i = (row * COLUMNS + col) * 4;
        if ((data[i + 3] ?? 0) < 128) continue;
        const r = data[i] ?? 0;
        const g = data[i + 1] ?? 0;
        const b = data[i + 2] ?? 0;
        // Posterize the art's own color: fewer tones, crisper sprite.
        const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        const stepped = Math.round(lum * (LEVELS - 1)) / (LEVELS - 1);
        const k = lum > 0 ? stepped / lum : 0;
        const channel = (v: number) => Math.min(255, Math.round(v * k));
        const dark = stepped < 0.35;
        cells.push({
          col,
          row,
          color: `rgb(${channel(r)} ${channel(g)} ${channel(b)})`,
          dark,
          fromX: (4 + Math.random() * 16) * SCALE,
          fromY: (Math.random() - 0.5) * 8 * SCALE,
          delay: ((COLUMNS - col) / COLUMNS) * 520 + Math.random() * 380,
        });
        edges[row] = col;
        counts[row] = (counts[row] ?? 0) + 1;
        if (dark) darks[row] = (darks[row] ?? 0) + 1;
      }
    }

    // The neck is the narrowest row between head and body; the head bobs above it.
    neck = Math.round(rows * 0.5);
    for (let row = Math.round(rows * 0.45); row < Math.round(rows * 0.8); row += 1) {
      if ((counts[row] ?? 0) < (counts[neck] ?? 0)) neck = row;
    }
    // The blindfold is the darkest band in the head; tears fall from its lower edge.
    let band = 0;
    for (let row = 0; row < neck; row += 1) {
      if ((darks[row] ?? 0) > (darks[band] ?? 0)) band = row;
    }
    tearRow = band;
    while (tearRow + 1 < neck && (darks[tearRow + 1] ?? 0) >= (darks[band] ?? 0) * 0.6) {
      tearRow += 1;
    }
    const inBand = cells.filter((cell) => cell.row === band);
    const left = Math.min(...inBand.map((cell) => cell.col));
    const right = Math.max(...inBand.map((cell) => cell.col));
    eyes = [Math.round(left + (right - left) * 0.3), Math.round(left + (right - left) * 0.6)];
    const bottom = cells.filter((cell) => cell.row === rows - 1);
    feet = [
      Math.min(...bottom.map((cell) => cell.col)),
      Math.max(...bottom.map((cell) => cell.col)),
    ];
  }

  function buildLayout(): void {
    const rect = canvas.getBoundingClientRect();
    if (!rows || rect.width === 0 || rect.height === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const fit = Math.min((rect.height * 0.78) / rows, (rect.width * 0.6) / COLUMNS);
    const size = Math.max(3, Math.floor(fit * dpr) / dpr);
    layout = {
      width: rect.width,
      height: rect.height,
      dpr,
      size,
      originX: Math.round(rect.width * 0.56 - (size * COLUMNS) / 2),
      originY: Math.round(rect.height * 0.95 - size * (rows + 1)),
    };
    seedMotes();
  }

  /** A pixel frayed off the sprite's right side, mostly from the head. */
  function spawnMote(scattered: boolean): Mote {
    const row =
      Math.random() < 0.82
        ? Math.floor(Math.random() * neck) - Math.round(6 * SCALE)
        : Math.floor(Math.random() * rows);
    const edge = edges[Math.max(0, Math.min(rows - 1, row))] ?? -1;
    const start = (row < 0 || edge < 0 ? COLUMNS * 0.55 : edge) + (1 + Math.random() * 2) * SCALE;
    const span = layout ? (layout.width - layout.originX) / layout.size - start : 20;
    const source = cells.filter(
      (cell) => cell.row === Math.max(0, row) && cell.col >= edge - 3 * SCALE,
    );
    const pick = source[Math.floor(Math.random() * source.length)];
    return {
      x: start + (scattered ? Math.random() ** 1.6 * span : 0),
      y: row,
      vx: (0.8 + Math.random() * 2.4) * SCALE,
      vy: -(Math.random() * 0.35) * SCALE,
      scale: [2, 1, 1, 1, 0.5][Math.floor(Math.random() * 5)] ?? 1,
      // Half carry the sprite's own light tones; the rest read as muted static.
      color: pick?.dark === false && Math.random() < 0.5 ? pick.color : undefined,
    };
  }

  function seedMotes(): void {
    if (!layout) return;
    const count = Math.round(Math.min(340, layout.width / 2.5));
    motes = Array.from({ length: count }, () => spawnMote(true));
  }

  function headShift(now: number): [number, number] {
    let dx = 0;
    let dy = 0;
    const bob = now - bobStart;
    if (bob >= 0 && bob < 720) dy = bob < 180 || (bob >= 360 && bob < 540) ? -1 : 0;
    const peek = now - peekStart;
    if (peek >= 0 && peek < 560) dx = [1, -1, 1, -1, 1, 0][Math.floor(peek / 95)] ?? 0;
    return [dx * STEP, dy * STEP];
  }

  function peek(now: number): void {
    if (still || now - peekStart < PEEK_MS + 1200) return;
    peekStart = now;
    tears.push(
      { col: eyes[0], y: tearRow + 1, vy: 0, born: now + 560 },
      { col: eyes[1], y: tearRow + 1, vy: 0, born: now + 700 },
    );
  }

  function draw(now: number): void {
    if (!layout) return;
    const { width, height, dpr, size, originX, originY } = layout;
    if (introStart < 0) introStart = now;
    const dt = Math.min(0.05, lastTime ? (now - lastTime) / 1000 : 0);
    lastTime = now;
    const elapsed = now - introStart;
    const gap = Math.max(1, Math.round(size * 0.1 * dpr)) / dpr;
    const box = size - gap;
    const snap = (cellsAway: number) => Math.round(cellsAway) * size;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    // Drifting pixels: they move in whole cells, fading as they leave.
    for (const mote of motes) {
      if (!still && visible) {
        mote.x += mote.vx * dt;
        mote.y += mote.vy * dt;
      }
      const x = originX + snap(mote.x);
      if (x > width || mote.y < -12 * SCALE) {
        Object.assign(mote, spawnMote(false));
        continue;
      }
      const edge = edges[Math.max(0, Math.min(rows - 1, Math.round(mote.y)))] ?? 0;
      const travel = (x - (originX + edge * size)) / Math.max(1, width - (originX + edge * size));
      ctx.globalAlpha = Math.max(0, 1 - travel) ** 1.4 * Math.min(1, elapsed / INTRO_MS);
      ctx.fillStyle = mote.color ?? palette.mote;
      const s = box * mote.scale;
      ctx.fillRect(x, originY + snap(mote.y), s, s);
    }
    ctx.globalAlpha = 1;

    // Ground shadow: one row of pixels under the boots.
    ctx.fillStyle = palette.ground;
    for (let col = feet[0] + 1; col < feet[1]; col += 1) {
      ctx.fillRect(originX + col * size, originY + rows * size, box, box * 0.5);
    }

    const [headX, headY] = headShift(now);
    for (const cell of cells) {
      const p = Math.min(1, Math.max(0, (elapsed - cell.delay) / 620));
      if (p <= 0) continue;
      const travel = 1 - easeOut(p);
      const head = cell.row < neck;
      const col = cell.col + cell.fromX * travel + (head ? headX : 0);
      const row = cell.row + cell.fromY * travel + (head ? headY : 0);
      ctx.globalAlpha = Math.min(1, p * 2.5);
      ctx.fillStyle = cell.color;
      ctx.fillRect(originX + snap(col), originY + snap(row), box, box);
    }
    ctx.globalAlpha = 1;

    // Tears: a two-cell drop with a one-cell tip, falling in whole cells and fading.
    ctx.fillStyle = palette.tear;
    const reach = 9 * SCALE;
    tears = tears.filter((tear) => {
      if (now < tear.born) return true;
      tear.vy += 26 * SCALE * dt;
      tear.y += tear.vy * dt;
      const fallen = tear.y - (tearRow + 1);
      if (fallen > reach) return false;
      ctx.globalAlpha = Math.max(0, 1 - fallen / reach);
      const x = originX + (tear.col + headX) * size;
      const y = originY + snap(tear.y);
      ctx.fillRect(x, y, size * 2 - gap, size * 2 - gap);
      ctx.fillRect(x + size * 0.5, y - size, box, box);
      return true;
    });
    ctx.globalAlpha = 1;
  }

  function loop(now: number): void {
    frame = 0;
    if (!visible || document.hidden) return;
    if (now > nextBob && now - peekStart > PEEK_MS) {
      bobStart = now;
      nextBob = now + 3600 + Math.random() * 3000;
    }
    draw(now);
    frame = requestAnimationFrame(loop);
  }

  function start(): void {
    if (still) {
      draw(performance.now());
      return;
    }
    if (!frame) {
      lastTime = 0;
      frame = requestAnimationFrame(loop);
    }
  }

  function refreshTheme(): void {
    palette = { ground: token("--line"), tear: token("--accent"), mote: token("--muted") };
    if (still) draw(performance.now());
  }

  image.addEventListener("load", () => {
    sample();
    refreshTheme();
    buildLayout();
    nextBob = performance.now() + INTRO_MS + 2400;
    // One peek once it has assembled, so the joke is seen.
    if (!still) window.setTimeout(() => peek(performance.now()), INTRO_MS + 900);
    start();
  });

  new ResizeObserver(() => {
    buildLayout();
    if (still) draw(performance.now());
  }).observe(canvas);

  new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true;
    if (visible) start();
  }).observe(canvas);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) start();
  });
  document.addEventListener("hush:theme", refreshTheme);

  const nearSprite = (event: PointerEvent): boolean => {
    if (!layout) return false;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left - layout.originX;
    const y = event.clientY - rect.top - layout.originY;
    return x >= 0 && y >= 0 && x <= layout.size * COLUMNS && y <= layout.size * rows;
  };
  stage.addEventListener("pointermove", (event) => {
    if (nearSprite(event)) peek(performance.now());
  });
  stage.addEventListener("pointerdown", (event) => {
    if (nearSprite(event)) peek(performance.now());
  });
}
