import { render } from "solid-js/web";
import { App } from "./App";
import { initAccent } from "./lib/accent";
import { initAutoUpdate } from "./lib/auto-update";
import { initLanguage } from "./lib/i18n";
import { initLocalComputer } from "./lib/local-computer";
import { initMascot } from "./lib/mascot";
import { initTextSize } from "./lib/text-size";
import { initTheme } from "./lib/theme";
import { initTimeZone } from "./lib/time-zone";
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
// This device's language, time zone and computer switch, read in every window.
initLanguage();
initTimeZone();
initLocalComputer();
// The main window sets the size for every window and tells the shell about
// the mascot and update checks; the pet just follows.
if (!pet) {
  initTextSize();
  initMascot();
  initAutoUpdate();
}
if (navigator.userAgent.includes("Electron") || window.hushDesktop !== undefined) {
  document.documentElement.classList.add("is-desktop");
}

const root = document.getElementById("root");
if (root) {
  render(() => (pet ? <Pet /> : <App />), root);
}
