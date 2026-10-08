import { dissolve } from "./dissolve";

/**
 * What any page learns on arrival, read in this tab and shown back to the visitor.
 * Nothing here is stored or sent; "Look away" dissolves it.
 */

type Facts = Record<"zone" | "time" | "language" | "screen" | "device" | "from", string>;

function system(agent: string): string {
  if (/iPhone|iPad|iPod/.test(agent)) return "iOS";
  if (/Android/.test(agent)) return "Android";
  if (/Mac OS X|Macintosh/.test(agent)) return "macOS";
  if (/Windows/.test(agent)) return "Windows";
  if (/CrOS/.test(agent)) return "ChromeOS";
  if (/Linux/.test(agent)) return "Linux";
  return "Unknown system";
}

function browser(agent: string): string {
  if (/Edg\//.test(agent)) return "Edge";
  if (/Firefox\//.test(agent)) return "Firefox";
  if (/Chrome\//.test(agent)) return "Chrome";
  if (/Safari\//.test(agent)) return "Safari";
  return "a browser";
}

function read(): Facts {
  const agent = navigator.userAgent;
  let from = "Typed or bookmarked";
  try {
    if (document.referrer) from = new URL(document.referrer).hostname;
  } catch {
    // An unreadable referrer is simply not shown.
  }
  return {
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Unknown",
    time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    language: navigator.language,
    screen: `${screen.width} × ${screen.height}`,
    device: `${system(agent)}, ${browser(agent)}`,
    from,
  };
}

export function mountDossier(file: HTMLElement): void {
  const body = file.querySelector<HTMLElement>("[data-file-body]");
  const gone = file.querySelector<HTMLElement>("[data-file-gone]");
  const go = file.querySelector<HTMLButtonElement>("[data-file-go]");
  const again = file.querySelector<HTMLButtonElement>("[data-file-again]");
  const state = file.querySelector<HTMLElement>("[data-file-state]");
  if (!body || !gone || !go || !again || !state) return;

  function fill(): void {
    const facts = read();
    for (const slot of file.querySelectorAll<HTMLElement>("[data-fact]")) {
      slot.textContent = facts[slot.dataset.fact as keyof Facts] ?? "";
    }
  }

  fill();

  go.addEventListener("click", async () => {
    go.disabled = true;
    state.textContent = "Looking away…";
    await dissolve(body, file);
    file.dataset.state = "gone";
    state.textContent = "Nothing kept";
    again.focus();
  });

  again.addEventListener("click", () => {
    fill();
    file.dataset.state = "seen";
    state.textContent = "Not sent";
    go.disabled = false;
    go.focus();
  });
}
