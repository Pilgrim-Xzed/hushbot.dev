import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initAccent } from "./lib/accent";
import { initTheme } from "./lib/theme";
import { initTypography } from "./lib/typography";
import { Pet } from "./Pet";
import "./styles.css";

// The desktop pet loads this same page as its own transparent surface.
const pet = new URLSearchParams(window.location.search).get("view") === "pet";
if (pet) document.documentElement.dataset.view = "pet";
// The pet is a near-black pill over any desktop, whatever the app's theme.
initTheme(pet ? "dark" : undefined);
initAccent();
initTypography();
if (navigator.userAgent.includes("Electron")) {
  document.documentElement.classList.add("is-desktop");
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<StrictMode>{pet ? <Pet /> : <App />}</StrictMode>);
}
