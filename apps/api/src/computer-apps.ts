import type { ComputerAppId } from "@hush/contracts";
import { COMPUTER_APPS } from "@hush/contracts";

/*
 * Only catalog constants or a server-built, allowlisted composer page enter
 * the shell. Screen-specific DISPLAY and browser profiles come from
 * Computer.exec's provider boundary. Never retain browser output: even a
 * startup error can contain a profile path or signed-in address.
 */

/** The characters a page may carry into the launcher's single-quoted literal. */
const SHELL_SAFE = /^[A-Za-z0-9%._~:/?#&=+-]+$/;

/** The detached Chromium launch for one allowlisted https page. */
export function browserLaunchCommand(url: string, allowed: (url: string) => boolean): string {
  if (!allowed(url) || !SHELL_SAFE.test(url)) throw new Error("Unopenable page");
  // Python is already part of every Hush computer image. Popen detaches the
  // browser without a shell/background-launch race, and wait catches immediate
  // failures while allowing a new browser to stay open after this RPC returns.
  const launcher = [
    "import subprocess, sys",
    "try:",
    '    browser = subprocess.Popen(["chromium", "--new-window", sys.argv[1]], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)',
    "except OSError:",
    "    sys.exit(127)",
    "try:",
    "    sys.exit(browser.wait(timeout=0.3))",
    "except subprocess.TimeoutExpired:",
    "    sys.exit(0)",
  ].join("\n");
  return `python3 -c '${launcher}' '${url}'`;
}

/** The launch for one catalog app; the catalog is its own allowlist. */
export function computerAppCommand(appId: ComputerAppId): string {
  const app = COMPUTER_APPS.find((entry) => entry.id === appId);
  if (!app) throw new Error("Unknown app");
  return browserLaunchCommand(app.url, () => true);
}
