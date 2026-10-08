/**
 * Turns the text inside `source` into pixels that drift off to the right and fade,
 * the same way HUSH frays in the hero. The text is redrawn onto a canvas, sampled on
 * a small grid, then hidden while its pixels leave. Resolves when they are gone.
 */

type Speck = { x: number; y: number; vx: number; vy: number; delay: number; color: string };

const STEP = 2;
const LIFE = 1000;

export function dissolve(source: HTMLElement, stage: HTMLElement): Promise<void> {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return Promise.resolve();

  const stageBox = stage.getBoundingClientRect();
  const sourceBox = source.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const left = sourceBox.left - stageBox.left;
  const top = sourceBox.top - stageBox.top;
  // The pixels drift to the viewport edge, so the canvas reaches it.
  const width = document.documentElement.clientWidth - sourceBox.left;
  const pad = 40;
  const height = sourceBox.height + pad * 2;

  const canvas = document.createElement("canvas");
  canvas.className = "dissolve";
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  canvas.style.left = `${left}px`;
  canvas.style.top = `${top - pad}px`;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return Promise.resolve();
  ctx.scale(dpr, dpr);

  // Redraw every text leaf exactly where it sits, in its own font and color.
  const leaves = [...source.querySelectorAll<HTMLElement>("*")].filter(
    (element) => element.children.length === 0 && element.textContent?.trim(),
  );
  ctx.textBaseline = "middle";
  for (const leaf of leaves) {
    const box = leaf.getBoundingClientRect();
    const style = getComputedStyle(leaf);
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    ctx.fillStyle = style.color;
    ctx.fillText(
      leaf.textContent?.trim() ?? "",
      box.left - sourceBox.left,
      box.top - sourceBox.top + pad + box.height / 2,
    );
  }

  const step = Math.round(STEP * dpr);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const specks: Speck[] = [];
  const textWidth = sourceBox.width;
  for (let y = 0; y < canvas.height; y += step) {
    for (let x = 0; x < canvas.width; x += step) {
      const i = (y * canvas.width + x) * 4;
      if ((data[i + 3] ?? 0) < 110) continue;
      const cssX = x / dpr;
      specks.push({
        x: cssX,
        y: y / dpr,
        vx: 0,
        vy: 0,
        // A sweep from left to right, loosened so it frays rather than wipes.
        delay: (cssX / textWidth) * 520 + Math.random() * 320,
        color: `rgb(${data[i]} ${data[i + 1]} ${data[i + 2]})`,
      });
    }
  }

  stage.append(canvas);
  source.setAttribute("data-dissolving", "");

  return new Promise((resolve) => {
    const started = performance.now();
    let last = started;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const elapsed = now - started;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      let alive = 0;
      for (const speck of specks) {
        const age = elapsed - speck.delay;
        if (age > LIFE) continue;
        alive += 1;
        if (age > 0) {
          speck.vx += (380 + Math.random() * 520) * dt;
          speck.vy += (Math.random() - 0.6) * 140 * dt;
          speck.x += speck.vx * dt;
          speck.y += speck.vy * dt;
        }
        ctx.globalAlpha = age > 0 ? Math.max(0, 1 - age / LIFE) : 1;
        ctx.fillStyle = speck.color;
        // Moving specks snap to the grid, so they travel as pixels, not blur.
        const sx = Math.round(speck.x / STEP) * STEP;
        const sy = Math.round(speck.y / STEP) * STEP;
        ctx.fillRect(sx, sy, STEP - 0.5, STEP - 0.5);
      }
      if (alive > 0) {
        requestAnimationFrame(frame);
        return;
      }
      canvas.remove();
      source.removeAttribute("data-dissolving");
      resolve();
    };
    requestAnimationFrame(frame);
  });
}
