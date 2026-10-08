import { useEffect, useRef } from "react";

/**
 * A halftone dot field behind a character: dots swell and crowd toward the focus,
 * break into irregular clusters and strays toward the edges, over a faint grain. It
 * breathes slowly and sends a ripple out whenever `pulseKey` changes. Ink comes from
 * the theme tokens; motion stops under reduced motion and while the page is hidden.
 */

type DotFieldProps = {
  /** A new value sends a ripple out from the focus (a new character or computer). */
  pulseKey: string;
  /** Where the field is densest, as fractions of its width and height. */
  focus?: { x: number; y: number };
  className?: string;
};

const FRAME_MS = 40;
const RIPPLE_MS = 900;

/** A 32-bit integer hash of a grid cell, mapped to [0, 1). */
function hash(x: number, y: number, seed = 0): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise: neighbouring cells blend, so density drifts in soft patches. */
function noise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = (x - xi) ** 2 * (3 - 2 * (x - xi));
  const v = (y - yi) ** 2 * (3 - 2 * (y - yi));
  const a = hash(xi, yi, 7);
  const b = hash(xi + 1, yi, 7);
  const c = hash(xi, yi + 1, 7);
  const d = hash(xi + 1, yi + 1, 7);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Muted, not ink: the field is a haze the character stands on, in either theme. */
function ink(): string {
  return getComputedStyle(document.documentElement).getPropertyValue("--muted").trim() || "gray";
}

export function DotField({ pulseKey, focus = { x: 0.5, y: 0.55 }, className }: DotFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pulse = useRef<(() => void) | null>(null);
  const focusX = focus.x;
  const focusY = focus.y;

  useEffect(() => {
    const canvas = canvasRef.current;
    // jsdom has neither layout nor a 2D context: the field is decoration, so it just stays empty.
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const ctx = context;
    const still =
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let color = ink();
    let rippleStart = Number.NEGATIVE_INFINITY;
    let frame = 0;
    let last = 0;
    let visible = true;

    function draw(now: number): void {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      if (width === 0 || height === 0) return;
      ctx.fillStyle = color;

      const spacing = Math.max(5.5, Math.min(7.5, Math.min(width, height) / 46));
      const maxRadius = spacing * 0.38;
      const cx = width * focusX;
      const cy = height * focusY;
      const reach = Math.min(width, height) * 0.68;
      const time = still ? 0 : now / 1000;
      const rippleAge = (now - rippleStart) / RIPPLE_MS;
      const rippleRadius = rippleAge * reach * 1.3;
      const columns = Math.ceil(width / spacing);
      const rows = Math.ceil(height / spacing);

      for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
          const x = column * spacing + spacing / 2;
          const y = row * spacing + spacing / 2;
          const distance = Math.hypot(x - cx, (y - cy) * 1.08);
          const near = Math.max(0, 1 - distance / reach);
          const falloff = near ** 1.25;
          const roll = hash(column, row);

          // Gaps open up toward the edges, so the field frays instead of ending.
          if (roll < 0.14 * (1 - falloff)) continue;
          let level =
            falloff * (0.45 + 0.75 * noise(column * 0.16 + time * 0.08, row * 0.16 - time * 0.06));
          // Strays: the odd dot, and now and then a heavy one, scattered past the halo.
          if (roll > 0.982) level = Math.max(level, 0.1 + hash(column, row, 3) * 0.25);
          if (roll > 0.998) level = Math.max(level, 0.38);
          if (rippleAge >= 0 && rippleAge < 1) {
            const band = (distance - rippleRadius) / (spacing * 3.2);
            level += Math.exp(-band * band) * 0.55 * (1 - rippleAge);
          }
          const radius = maxRadius * Math.sqrt(Math.min(level, 1.15));
          if (radius < 0.35) continue;
          // Light: a haze the character stands on, never print that competes with it.
          ctx.globalAlpha = Math.min(0.45, 0.08 + level * 0.38);
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Grain: fixed specks, faint, so the paper reads as printed rather than flat.
      ctx.globalAlpha = 0.045;
      const specks = Math.round((width * height) / 650);
      for (let speck = 0; speck < specks; speck += 1) {
        ctx.fillRect(hash(speck, 1, 11) * width, hash(speck, 2, 13) * height, 1, 1);
      }
      ctx.globalAlpha = 1;
    }

    function loop(now: number): void {
      frame = 0;
      if (!visible || document.hidden) return;
      if (now - last >= FRAME_MS) {
        last = now;
        draw(now);
      }
      frame = requestAnimationFrame(loop);
    }

    function start(): void {
      if (still) {
        draw(performance.now());
        return;
      }
      if (!frame) frame = requestAnimationFrame(loop);
    }

    function resize(): void {
      const box = canvas?.getBoundingClientRect();
      if (!canvas || !box) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = box.width;
      height = box.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      draw(performance.now());
    }

    pulse.current = () => {
      rippleStart = performance.now();
      if (still) return;
      start();
    };

    const sizes = new ResizeObserver(resize);
    sizes.observe(canvas);
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
      if (visible) start();
    });
    seen.observe(canvas);
    // The theme toggle rewrites data-theme on <html>; the dots follow its ink.
    const theme = new MutationObserver(() => {
      color = ink();
      draw(performance.now());
    });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const onVisibility = () => {
      if (!document.hidden) start();
    };
    document.addEventListener("visibilitychange", onVisibility);
    resize();
    start();

    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      seen.disconnect();
      theme.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      pulse.current = null;
    };
  }, [focusX, focusY]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: pulseKey is the trigger.
  useEffect(() => {
    pulse.current?.();
  }, [pulseKey]);

  return (
    <div className={className} aria-hidden="true">
      <canvas ref={canvasRef} className="dot-field-canvas" />
    </div>
  );
}
