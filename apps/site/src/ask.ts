/**
 * A FAQ as a chat with HUSH, in the app's bubble style. Each question chip carries its
 * fixed answer in `data-a`, so any page can host one. No model, no network.
 */

function stamp(): string {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function mountAsk(section: HTMLElement, reduceMotion: boolean): void {
  const log = section.querySelector<HTMLElement>("[data-chat-log]");
  const status = section.querySelector<HTMLElement>("[data-chat-state]");
  const chips = [...section.querySelectorAll<HTMLButtonElement>("[data-a]")];
  if (!log || !status) return;
  const chat = log;
  const state = status;

  const follow = () => {
    chat.scrollTop = chat.scrollHeight;
  };

  function bubble(role: "owner" | "bot", text: string): HTMLElement {
    const item = document.createElement("div");
    item.className = `bubble-row ${role}`;
    const body = document.createElement("p");
    body.className = "bubble";
    body.textContent = text;
    const meta = document.createElement("p");
    meta.className = "bubble-meta";
    meta.textContent = role === "owner" ? `${stamp()} · Sent` : stamp();
    item.append(body, meta);
    chat.append(item);
    follow();
    return item;
  }

  async function ask(chip: HTMLButtonElement): Promise<void> {
    const answer = chip.dataset.a;
    if (!answer) return;
    for (const other of chips) other.disabled = true;
    chip.setAttribute("data-asked", "");
    const sent = bubble("owner", chip.textContent?.trim() ?? "");
    state.textContent = "Thinking…";

    const typing = document.createElement("div");
    typing.className = "bubble-row bot";
    typing.innerHTML =
      '<p class="bubble typing" aria-label="Hush is typing"><i></i><i></i><i></i></p>';
    chat.append(typing);
    follow();
    await new Promise((resolve) => window.setTimeout(resolve, reduceMotion ? 0 : 700));
    typing.remove();

    bubble("bot", answer);
    // "Read" is earned by a durable reply, as in the app.
    const meta = sent.querySelector(".bubble-meta");
    if (meta) meta.textContent = `${meta.textContent?.split(" · ")[0]} · Read`;
    state.textContent = "Ready";
    for (const other of chips) other.disabled = false;
  }

  for (const chip of chips) chip.addEventListener("click", () => void ask(chip));
}
