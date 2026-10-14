import { desktopBridge } from "./desktop";

export type ClaudeFontState = "idle" | "loading" | "ready" | "unavailable";

const listeners = new Set<() => void>();
let state: ClaudeFontState = "idle";
let pending: Promise<void> | undefined;

export function claudeFontState(): ClaudeFontState {
  return state;
}

export function subscribeClaudeFonts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function update(next: ClaudeFontState): void {
  state = next;
  for (const listener of listeners) listener();
}

/** Fonts stay on this device: no network, storage, or redistribution in the web bundle. */
export function ensureClaudeFonts(): Promise<void> {
  if (pending) return pending;
  update("loading");
  pending = loadFonts().then(
    () => update("ready"),
    () => update("unavailable"),
  );
  return pending;
}

async function loadFonts(): Promise<void> {
  if (typeof FontFace === "undefined" || !document.fonts) throw new Error("Fonts unavailable");
  const load = desktopBridge()?.loadClaudeFonts;
  const fonts = load ? await load() : [];
  if (fonts.length > 0) {
    const keys = new Set<string>();
    if (fonts.length > 4) throw new Error("Invalid font set");
    const faces = fonts.map((font) => {
      const key = `${font.family}:${font.style}`;
      if (
        (font.family !== "sans" && font.family !== "mono") ||
        (font.style !== "normal" && font.style !== "italic") ||
        !(font.data instanceof Uint8Array) ||
        font.data.byteLength === 0 ||
        font.data.byteLength > 1024 * 1024 ||
        keys.has(key)
      )
        throw new Error("Invalid font");
      keys.add(key);
      return new FontFace(
        font.family === "sans" ? "Hush Claude Sans" : "Hush Claude Mono",
        new Uint8Array(font.data).buffer,
        { weight: "300 800", style: font.style, display: "swap" },
      );
    });
    if (!keys.has("sans:normal") || !keys.has("mono:normal")) throw new Error("Incomplete fonts");
    const loaded = await Promise.all(faces.map((face) => face.load()));
    for (const face of loaded) document.fonts.add(face);
    return;
  }

  // An independently installed copy also works in browsers and other desktop platforms.
  const faces = [
    new FontFace(
      "Hush Claude Sans",
      'local("AnthropicSansVariable-TextRegular"), local("Anthropic Sans Variable Text Regular")',
      { weight: "300 800", display: "swap" },
    ),
    new FontFace(
      "Hush Claude Mono",
      'local("AnthropicMonoWebWeb-Regular"), local("Anthropic Mono Web")',
      { weight: "300 800", display: "swap" },
    ),
  ];
  const loaded = await Promise.all(faces.map((face) => face.load()));
  for (const face of loaded) document.fonts.add(face);
}
