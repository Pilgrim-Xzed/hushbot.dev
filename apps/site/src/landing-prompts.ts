const prompts = new Map([
  ["research", "Find the useful ideas in these notes."],
  ["plan", "Help me turn this idea into a plan."],
  ["create", "Build a simple page for my next project."],
]);

export function mountLandingPrompts(root: HTMLElement): void {
  const text = root.querySelector<HTMLElement>("[data-prompt-text]");
  const buttons = root.querySelectorAll<HTMLButtonElement>("button[data-prompt]");
  if (!text) return;

  function selectPrompt(key: string): void {
    const prompt = prompts.get(key);
    if (!prompt || !text) return;
    text.textContent = prompt;
    for (const button of buttons) {
      button.setAttribute("aria-pressed", String(button.dataset.prompt === key));
    }
  }

  selectPrompt("research");
  for (const button of buttons) {
    button.addEventListener("click", () => selectPrompt(button.dataset.prompt ?? ""));
  }
}
