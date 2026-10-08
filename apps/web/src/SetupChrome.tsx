import { Brand } from "./Brand";
import { ThemeToggle } from "./ThemeToggle";

export type SetupStage = "account" | "workspace" | "plan" | "bot";

type SetupChromeProps = {
  stage?: SetupStage;
  onBack?: () => void;
  backLabel?: string;
  busy?: boolean;
};

/** Minimal shared chrome leaves each setup screen focused on its current choice. */
export function SetupChrome({ onBack, backLabel = "Back", busy = false }: SetupChromeProps) {
  return (
    <header className="setup-chrome">
      <Brand />
      <div className="setup-chrome-tools">
        {onBack ? (
          <button type="button" className="setup-back" onClick={onBack} disabled={busy}>
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M15 10H5m4-4-4 4 4 4" />
            </svg>
            {backLabel}
          </button>
        ) : null}
        <ThemeToggle />
      </div>
    </header>
  );
}
