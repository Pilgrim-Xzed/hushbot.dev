import { useSyncExternalStore } from "react";
import { currentTheme, subscribeTheme, toggleTheme } from "./lib/theme";

export function ThemeToggle() {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme);
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label="Switch color theme"
      onClick={toggleTheme}
    >
      {theme === "light" ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5" />
        </svg>
      )}
    </button>
  );
}
