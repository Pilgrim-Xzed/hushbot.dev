import { render } from "solid-js/web";
import { App } from "./App";
import { initAccent } from "./lib/accent";
import { initTextSize } from "./lib/text-size";
import { initTheme } from "./lib/theme";
import { initTypography } from "./lib/typography";
import { Pet } from "./Pet";
import "./styles.css";

declare global {
  interface Window {
    /** Set by the desktop shell's preload; its presence alone marks the desktop. */
    hushDesktop?: unknown;
  }
}

// The desktop pet loads this same page as its own transparent surface.
const pet = new URLSearchParams(window.location.search).get("view") === "pet";
if (pet) document.documentElement.dataset.view = "pet";
// The pet is a near-black pill over any desktop, whatever the app's theme.
initTheme(pet ? "dark" : undefined);
initAccent();
initTypography();
// The main window sets the size for every window; the pet just follows.
if (!pet) initTextSize();
if (navigator.userAgent.includes("Electron") || window.hushDesktop !== undefined) {
  document.documentElement.classList.add("is-desktop");
}

const root = document.getElementById("root");
if (root) {
  render(() => (pet ? <Pet /> : <App />), root);
}
