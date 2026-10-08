/**
 * The shortest sign-up form: every field is struck out and refuses input; the one
 * button produces an account number in the app's format, made in this tab and never
 * sent anywhere.
 */

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** 15 random bytes as 24 Crockford base32 characters, like packages/core identity. */
function exampleNumber(): string {
  let buffer = 0;
  let bits = 0;
  let encoded = "";
  for (const byte of crypto.getRandomValues(new Uint8Array(15))) {
    buffer = ((buffer << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      encoded += CROCKFORD.charAt((buffer >> bits) & 31);
    }
  }
  return encoded;
}

export function mountSignup(form: HTMLElement, reduceMotion: boolean): void {
  const go = form.querySelector<HTMLButtonElement>("[data-signup-go]");
  const key = form.querySelector<HTMLElement>("[data-key]");
  const field = form.querySelector<HTMLElement>("[data-key-field]");
  const state = form.querySelector<HTMLElement>("[data-key-state]");
  const spoken = form.querySelector<HTMLElement>("[data-key-text]");
  if (!go || !key || !field || !state || !spoken) return;
  let timer = 0;

  // Fields that refuse: a poke gets a shake, nothing else.
  for (const nope of form.querySelectorAll<HTMLElement>("[data-nope]")) {
    nope.addEventListener("pointerdown", () => {
      nope.removeAttribute("data-shake");
      void nope.offsetWidth;
      nope.setAttribute("data-shake", "");
    });
  }

  function generate(): void {
    if (!key || !field || !state || !spoken) return;
    window.clearInterval(timer);
    const number = exampleNumber();
    const chars: HTMLSpanElement[] = [];
    const groups = Array.from({ length: 6 }, () => {
      const group = document.createElement("span");
      group.className = "key-group";
      for (let i = 0; i < 4; i += 1) {
        const char = document.createElement("span");
        char.className = "key-char";
        chars.push(char);
        group.append(char);
      }
      return group;
    });
    field.replaceChildren(...groups);
    key.removeAttribute("data-settled");
    state.textContent = "Generating…";
    spoken.textContent = "";

    const started = performance.now();
    const tick = () => {
      const elapsed = performance.now() - started;
      let pending = 0;
      chars.forEach((char, i) => {
        if (reduceMotion || elapsed > 260 + i * 42) {
          char.textContent = number.charAt(i);
          char.setAttribute("data-settled", "");
        } else {
          char.textContent = CROCKFORD.charAt(Math.floor(Math.random() * CROCKFORD.length));
          pending += 1;
        }
      });
      if (pending > 0) return;
      window.clearInterval(timer);
      key.setAttribute("data-settled", "");
      state.textContent = "Example";
      spoken.textContent = `Example account number ${number.match(/.{4}/g)?.join("-") ?? number}`;
    };
    tick();
    if (!reduceMotion) timer = window.setInterval(tick, 50);
  }

  go.addEventListener("click", () => {
    form.dataset.step = "number";
    generate();
    key.querySelector<HTMLButtonElement>("[data-key-again]")?.focus();
  });
  key.querySelector("[data-key-again]")?.addEventListener("click", generate);
  form.querySelector("[data-key-back]")?.addEventListener("click", () => {
    window.clearInterval(timer);
    form.dataset.step = "form";
    go.focus();
  });
}
