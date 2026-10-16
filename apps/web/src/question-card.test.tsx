import type { QuestionBlock } from "@hush/contracts";
import { MESSAGE_TEXT_MAX_LENGTH, PRODUCT_URL_MAX_LENGTH } from "@hush/contracts";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { expect, test, vi } from "vitest";
import { SendUnsettledError } from "./lib/pending-sends";
import type { QuestionAnswer } from "./lib/question";
import { QuestionAnswerError, QuestionCard, siteAddress } from "./QuestionCard";
import questionStyles from "./question.css?raw";
import { flush, renderWithProps } from "./test-solid";

const QUESTION: QuestionBlock = {
  kind: "question",
  id: "test-question",
  question: "Where should we start?",
  options: [
    { label: "Quick summary", description: "A short overview" },
    { label: "Deep dive", description: "Every detail, with sources" },
    { label: "Just the steps" },
  ],
  recommended: 0,
};
const SEVERAL: QuestionBlock = { ...QUESTION, multiple: true, recommended: undefined };

/** A send that settles only when the test says so. */
function pendingAnswer() {
  let settle!: (sent: boolean) => void;
  let fail!: (error: Error) => void;
  const onAnswer = vi.fn(
    (_answer: QuestionAnswer) =>
      new Promise<boolean>((resolve, reject) => {
        settle = resolve;
        fail = reject;
      }),
  );
  return { onAnswer, settle: (sent = true) => settle(sent), fail: () => fail(new Error("x")) };
}

const option = (name: string) => screen.getByRole("radio", { name });
const box = (name: string) => screen.getByRole("checkbox", { name });
const field = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your own answer or request" });
const sendButton = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Send answer" });
const keyOf = (row: HTMLElement) => row.querySelector<HTMLElement>(".question-key");
const card = () => document.querySelector<HTMLElement>(".question-card");
const type = (text: string) => fireEvent.input(field(), { target: { value: text } });

test("an open question is a radio group named by its question, with keyed, described options and a field of the owner's own", () => {
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={vi.fn()} />);
  const group = screen.getByRole("radiogroup", { name: "Where should we start?" });
  const options = within(group).getAllByRole("radio");
  expect(options.map((row) => row.textContent)).toEqual([
    "1Quick summarySuggestedA short overview",
    "2Deep diveEvery detail, with sources",
    "3Just the steps",
  ]);
  expect(options.map((row) => row.getAttribute("aria-checked"))).toEqual([
    "false",
    "false",
    "false",
  ]);
  expect(options.map((row) => row.getAttribute("aria-keyshortcuts"))).toEqual(["1", "2", "3"]);
  // The suggested option says so to assistive tech too, alongside its description.
  const describedBy = option("Quick summary").getAttribute("aria-describedby") ?? "";
  expect(describedBy.split(" ").map((id) => document.getElementById(id)?.textContent)).toEqual([
    "Suggested",
    "A short overview",
  ]);
  expect(option("Just the steps").getAttribute("aria-describedby")).toBeNull();
  // One stop in the tab order for the options, then the field; no send until there are words.
  expect(options.map((row) => row.tabIndex)).toEqual([0, -1, -1]);
  expect(field().placeholder).toBe("Your own answer or request…");
  // Its words leave room for the longest label a pick could send with them.
  expect(field().maxLength).toBe(MESSAGE_TEXT_MAX_LENGTH - "Just the steps".length - 1);
  expect(sendButton()).toBeNull();
  // Its key is a pen, not a number, and nothing explains how to answer.
  expect(field().closest(".question-own")?.querySelector(".question-key svg")).toBeTruthy();
  expect(card()?.textContent).not.toMatch(/select|choose|type/i);
});

test("the card never takes focus from the composer when it appears", () => {
  const composer = document.createElement("textarea");
  document.body.append(composer);
  composer.focus();
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={vi.fn()} />);
  expect(document.activeElement).toBe(composer);
  composer.remove();
});

test("one click answers once: its key latches with a check, the rest dim, and nothing else answers", async () => {
  const answer = pendingAnswer();
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={answer.onAnswer} />);
  fireEvent.click(option("Deep dive"));
  expect(answer.onAnswer).toHaveBeenCalledExactlyOnceWith({ selected: [1] });
  expect(option("Deep dive").getAttribute("aria-checked")).toBe("true");
  expect(keyOf(option("Deep dive"))?.hasAttribute("data-picked")).toBe(true);
  expect(keyOf(option("Quick summary"))?.hasAttribute("data-picked")).toBe(false);
  expect(option("Deep dive").hasAttribute("data-dim")).toBe(false);
  expect(option("Quick summary").hasAttribute("data-dim")).toBe(true);
  expect(field().closest(".question-own-clip")?.hasAttribute("data-dim")).toBe(true);
  for (const row of screen.getAllByRole("radio")) {
    expect(row.getAttribute("aria-disabled")).toBe("true");
  }
  expect(field().readOnly).toBe(true);
  fireEvent.click(option("Quick summary"));
  fireEvent.keyDown(option("Deep dive"), { key: "3" });
  answer.settle();
  await flush(2);
  // Sent: it holds the pick until the conversation moves on.
  fireEvent.click(option("Just the steps"));
  expect(answer.onAnswer).toHaveBeenCalledOnce();
  expect(option("Deep dive").getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed send restores the card and says so; the next pick clears it", async () => {
  const answer = pendingAnswer();
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={answer.onAnswer} />);
  fireEvent.click(option("Deep dive"));
  answer.fail();
  await flush(2);
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t send. Try again.");
  for (const row of screen.getAllByRole("radio")) {
    expect(row.getAttribute("aria-checked")).toBe("false");
    expect(row.getAttribute("aria-disabled")).toBeNull();
    expect(row.hasAttribute("data-dim")).toBe(false);
  }
  expect(field().readOnly).toBe(false);
  fireEvent.click(option("Quick summary"));
  expect(answer.onAnswer).toHaveBeenLastCalledWith({ selected: [0] });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a send the caller declined restores the card without an error", async () => {
  const onAnswer = vi.fn(async () => false);
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={onAnswer} />);
  fireEvent.click(option("Deep dive"));
  await flush(2);
  expect(onAnswer).toHaveBeenCalledOnce();
  expect(option("Deep dive").getAttribute("aria-checked")).toBe("false");
  expect(option("Deep dive").getAttribute("aria-disabled")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("arrows, Home and End move between options without answering; Enter and Space answer", () => {
  const onAnswer = vi.fn(async () => true);
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={onAnswer} />);
  const [first, second, third] = screen.getAllByRole("radio") as HTMLElement[];
  first?.focus();
  fireEvent.keyDown(first as HTMLElement, { key: "ArrowDown" });
  expect(document.activeElement).toBe(second);
  expect(screen.getAllByRole("radio").map((row) => row.tabIndex)).toEqual([-1, 0, -1]);
  fireEvent.keyDown(second as HTMLElement, { key: "End" });
  expect(document.activeElement).toBe(third);
  fireEvent.keyDown(third as HTMLElement, { key: "ArrowDown" });
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first as HTMLElement, { key: "ArrowUp" });
  expect(document.activeElement).toBe(third);
  fireEvent.keyDown(third as HTMLElement, { key: "Home" });
  expect(document.activeElement).toBe(first);
  expect(onAnswer).not.toHaveBeenCalled();

  fireEvent.keyDown(first as HTMLElement, { key: "ArrowRight" });
  fireEvent.keyDown(second as HTMLElement, { key: "Enter" });
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ selected: [1] });
});

test("Space answers the focused option", () => {
  const onAnswer = vi.fn(async () => true);
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={onAnswer} />);
  fireEvent.keyDown(option("Just the steps"), { key: " " });
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ selected: [2] });
});

test("a digit answers its option from anywhere in the card, but never while typing", () => {
  const onAnswer = vi.fn(async () => true);
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={onAnswer} />);
  fireEvent.keyDown(option("Quick summary"), { key: "4" });
  fireEvent.keyDown(option("Quick summary"), { key: "2", metaKey: true });
  fireEvent.keyDown(field(), { key: "2" });
  expect(onAnswer).not.toHaveBeenCalled();
  fireEvent.keyDown(option("Quick summary"), { key: "3" });
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ selected: [2] });
  expect(document.activeElement).toBe(option("Just the steps"));
});

test("the owner's own answer or request: Enter sends the words, Shift+Enter keeps writing", async () => {
  const answer = pendingAnswer();
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={answer.onAnswer} />);
  // Only words bring the send; spaces are not words.
  type("   ");
  expect(sendButton()).toBeNull();
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(answer.onAnswer).not.toHaveBeenCalled();

  type("  Compare two laptops\nunder budget  ");
  expect(sendButton()).toBeTruthy();
  fireEvent.keyDown(field(), { key: "Enter", shiftKey: true });
  fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
  // WebKit's Enter that commits a composition no longer says it composes, but says 229.
  fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 });
  expect(answer.onAnswer).not.toHaveBeenCalled();
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(answer.onAnswer).toHaveBeenCalledExactlyOnceWith({
    selected: [],
    text: "Compare two laptops\nunder budget",
  });
  // Sending, its own row is the pick: its key checks, the options dim, and nothing else answers.
  const own = field().closest<HTMLElement>(".question-own-clip");
  expect(own?.querySelector(".question-key")?.hasAttribute("data-picked")).toBe(true);
  expect(own?.hasAttribute("data-dim")).toBe(false);
  expect(option("Deep dive").hasAttribute("data-dim")).toBe(true);
  expect(field().readOnly).toBe(true);
  fireEvent.click(option("Deep dive"));
  fireEvent.click(sendButton() as HTMLButtonElement);
  expect(answer.onAnswer).toHaveBeenCalledOnce();

  // A failure keeps the words for another try, sent with the button this time.
  answer.fail();
  await flush(2);
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t send. Try again.");
  expect(field().value).toBe("  Compare two laptops\nunder budget  ");
  expect(own?.querySelector(".question-key")?.hasAttribute("data-picked")).toBe(false);
  fireEvent.click(sendButton() as HTMLButtonElement);
  expect(answer.onAnswer).toHaveBeenLastCalledWith({
    selected: [],
    text: "Compare two laptops\nunder budget",
  });
});

test("an answer whose send is unsettled keeps its words without a failure line; one sent meanwhile reads Sending…", async () => {
  const onAnswer = vi
    .fn<(answer: QuestionAnswer) => Promise<boolean>>()
    .mockRejectedValueOnce(new SendUnsettledError())
    .mockRejectedValueOnce(new QuestionAnswerError("Sending…"));
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={onAnswer} />);
  type("Compare two laptops");
  fireEvent.keyDown(field(), { key: "Enter" });
  await flush(2);
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ selected: [], text: "Compare two laptops" });
  // The words wait in the composer's pending send, which says so: the card says nothing.
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("Couldn’t send. Try again.")).toBeNull();
  expect(field().value).toBe("Compare two laptops");
  expect(field().readOnly).toBe(false);
  // Answered again while that send is still on its way: the card says the composer's word.
  fireEvent.keyDown(field(), { key: "Enter" });
  await flush(2);
  expect(onAnswer).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("alert").textContent).toBe("Sending…");
  expect(field().value).toBe("Compare two laptops");
});

test("a pick made with words already in the field sends them together, never dropping them", () => {
  const onAnswer = vi.fn(async () => true);
  render(() => <QuestionCard block={QUESTION} state="open" onAnswer={onAnswer} />);
  type("  focus on EU sources ");
  fireEvent.click(option("Deep dive"));
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ selected: [1], text: "focus on EU sources" });
});

test("a key held down from the keyboard is pressed until it comes back up", () => {
  render(() => <QuestionCard block={SEVERAL} state="open" onAnswer={vi.fn()} />);
  const pressed = () =>
    screen.getAllByRole("checkbox").filter((row) => row.hasAttribute("data-pressed"));
  fireEvent.keyDown(box("Deep dive"), { key: " " });
  expect(pressed()).toEqual([box("Deep dive")]);
  fireEvent.keyUp(box("Deep dive"), { key: " " });
  expect(pressed()).toEqual([]);
  fireEvent.keyDown(box("Deep dive"), { key: "3" });
  expect(pressed()).toEqual([box("Just the steps")]);
  fireEvent.keyUp(box("Just the steps"), { key: "3" });
  expect(pressed()).toEqual([]);
  // Arrows only move: nothing presses.
  fireEvent.keyDown(box("Just the steps"), { key: "ArrowUp" });
  expect(pressed()).toEqual([]);
});

test("several picks: checkboxes toggle, and Send (or Cmd/Ctrl+Enter) sends them with any words", async () => {
  const answer = pendingAnswer();
  render(() => <QuestionCard block={SEVERAL} state="open" onAnswer={answer.onAnswer} />);
  const group = screen.getByRole("group", { name: "Where should we start?" });
  expect(within(group).getAllByRole("checkbox")).toHaveLength(3);
  expect(screen.queryByText("Suggested")).toBeNull();
  // Its words leave room for every label in the same message.
  expect(field().maxLength).toBe(
    MESSAGE_TEXT_MAX_LENGTH - "Quick summary, Deep dive, Just the steps".length - 1,
  );
  expect(sendButton()).toBeNull();
  // Cmd+Enter with nothing picked sends nothing.
  fireEvent.keyDown(box("Quick summary"), { key: "Enter", metaKey: true });
  expect(answer.onAnswer).not.toHaveBeenCalled();

  fireEvent.click(box("Just the steps"));
  fireEvent.keyDown(box("Just the steps"), { key: "1" });
  fireEvent.keyDown(box("Quick summary"), { key: " " });
  fireEvent.keyDown(box("Quick summary"), { key: "Enter" });
  expect(box("Quick summary").getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(box("Quick summary"), { key: "2" });
  expect(box("Deep dive").getAttribute("aria-checked")).toBe("true");
  fireEvent.click(box("Deep dive"));
  expect(box("Deep dive").getAttribute("aria-checked")).toBe("false");
  expect(sendButton()).toBeTruthy();
  expect(answer.onAnswer).not.toHaveBeenCalled();

  fireEvent.keyDown(box("Quick summary"), { key: "Enter", ctrlKey: true });
  expect(answer.onAnswer).toHaveBeenCalledExactlyOnceWith({ selected: [0, 2] });
  expect(sendButton()?.getAttribute("aria-disabled")).toBe("true");
  expect(box("Deep dive").hasAttribute("data-dim")).toBe(true);
  fireEvent.click(sendButton() as HTMLButtonElement);
  fireEvent.click(box("Deep dive"));
  expect(answer.onAnswer).toHaveBeenCalledOnce();

  // A failure keeps the picks; words typed now go with them.
  answer.fail();
  await flush(2);
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t send. Try again.");
  expect(box("Quick summary").getAttribute("aria-checked")).toBe("true");
  expect(box("Just the steps").getAttribute("aria-checked")).toBe("true");
  type("Skip the intro");
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(answer.onAnswer).toHaveBeenLastCalledWith({ selected: [0, 2], text: "Skip the intro" });
});

test("disabled, the question shows open but nothing answers it", () => {
  const onAnswer = vi.fn(async () => true);
  render(() => <QuestionCard block={QUESTION} state="open" disabled onAnswer={onAnswer} />);
  fireEvent.click(option("Deep dive"));
  fireEvent.keyDown(option("Deep dive"), { key: "1" });
  fireEvent.keyDown(option("Deep dive"), { key: "Enter" });
  expect(onAnswer).not.toHaveBeenCalled();
  expect(option("Deep dive").getAttribute("aria-disabled")).toBe("true");
  expect(field().disabled).toBe(true);
});

test("answered, the picks stay in place, checked, and the rest is folded away", () => {
  render(() => (
    <QuestionCard
      block={{ ...SEVERAL, answer: { selected: [2, 0] } }}
      state="answered"
      onAnswer={vi.fn()}
    />
  ));
  expect(card()?.dataset.state).toBe("answered");
  // History arrives still: nothing enters or folds on screen.
  expect({ ...card()?.dataset }).toEqual({ state: "answered" });
  const kept = screen.getAllByRole("checkbox");
  expect(kept.map((row) => row.textContent)).toEqual([
    "1Quick summaryA short overview",
    "3Just the steps",
  ]);
  for (const row of kept) {
    expect(row.getAttribute("aria-checked")).toBe("true");
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.tabIndex).toBe(-1);
    expect(keyOf(row)?.hasAttribute("data-picked")).toBe(true);
  }
  // The folded rows are hidden from assistive tech and inert, the field among them.
  const folded = [...document.querySelectorAll<HTMLElement>(".question-row[data-folded]")];
  expect(folded.map((row) => row.textContent)).toEqual([
    "2Deep diveEvery detail, with sources",
    "",
  ]);
  for (const row of folded) {
    expect(row.getAttribute("aria-hidden")).toBe("true");
    expect(row.hasAttribute("inert")).toBe(true);
  }
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("answered in the owner's own words, those words stay in the field's row; unknown, just the question", () => {
  const view = renderWithProps(QuestionCard, {
    block: { ...QUESTION, answer: { selected: [] } },
    state: "answered",
    reply: "Neither: compare\ntwo laptops",
    onAnswer: vi.fn(),
  });
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  const own = document.querySelector<HTMLElement>(".question-own");
  expect(own?.hasAttribute("data-folded")).toBe(false);
  expect(own?.querySelector(".question-own-words")?.textContent).toBe(
    "Neither: compare\ntwo laptops",
  );
  expect(own?.querySelector(".question-key")?.hasAttribute("data-picked")).toBe(true);
  expect(card()?.hasAttribute("data-bare")).toBe(false);

  view.setProps({ reply: undefined });
  expect(card()?.hasAttribute("data-bare")).toBe(true);
  expect(card()?.querySelector(".question-group")?.getAttribute("aria-hidden")).toBe("true");
  expect(screen.queryByRole("radiogroup")).toBeNull();
  expect(screen.getByText("Where should we start?")).toBeTruthy();
});

test("passed over, only the question stays and nothing answers it", () => {
  const onAnswer = vi.fn(async () => true);
  const view = render(() => <QuestionCard block={QUESTION} state="passed" onAnswer={onAnswer} />);
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(card()?.hasAttribute("data-bare")).toBe(true);
  expect(card()?.querySelector(".question-group")?.hasAttribute("inert")).toBe(true);
  fireEvent.keyDown(view.container.querySelector(".question-card") as HTMLElement, { key: "1" });
  expect(onAnswer).not.toHaveBeenCalled();
});

test("answered while open on screen, the rest folds around the pick and focus stays with the card", async () => {
  const answer = pendingAnswer();
  const view = renderWithProps(QuestionCard, {
    block: QUESTION,
    state: "open",
    onAnswer: answer.onAnswer,
  });
  option("Deep dive").focus();
  fireEvent.keyDown(option("Deep dive"), { key: "Enter" });
  answer.settle();
  await flush(2);

  view.setProps({ block: { ...QUESTION, answer: { selected: [1] } }, state: "answered" });
  // It settles as the history would show it: no open width held once it folded.
  expect({ ...card()?.dataset }).toEqual({ state: "answered" });
  expect(document.activeElement).toBe(card());
  // The pick stays in its row, checked; everything else is folding away.
  expect(screen.getAllByRole("radio").map((row) => row.textContent)).toEqual([
    "2Deep diveEvery detail, with sources",
  ]);
  expect(option("Deep dive").getAttribute("aria-checked")).toBe("true");
  expect(document.querySelectorAll(".question-row[data-folded]")).toHaveLength(3);
});

test("its own words, sent from the card, stay in place before the owner's message arrives", async () => {
  const answer = pendingAnswer();
  const view = renderWithProps(QuestionCard, {
    block: QUESTION,
    state: "open",
    onAnswer: answer.onAnswer,
  });
  field().focus();
  type("Just tell me what's new");
  fireEvent.keyDown(field(), { key: "Enter" });
  answer.settle();
  await flush(2);

  view.setProps({ block: { ...QUESTION, answer: { selected: [] } }, state: "answered" });
  expect(document.activeElement).toBe(card());
  expect(document.querySelector(".question-own-words")?.textContent).toBe(
    "Just tell me what's new",
  );
  expect(screen.queryByRole("radio")).toBeNull();
  // The message it became, once it arrives, says the same.
  view.setProps({ reply: "Just tell me what's new" });
  expect(document.querySelector(".question-own-words")?.textContent).toBe(
    "Just tell me what's new",
  );
});

test("an arriving card rises in; one from the history renders still", () => {
  const view = renderWithProps(QuestionCard, {
    block: QUESTION,
    state: "open",
    entering: true,
    onAnswer: vi.fn(),
  });
  expect(card()?.hasAttribute("data-entering")).toBe(true);
  view.setProps({ entering: false });
  expect(card()?.hasAttribute("data-entering")).toBe(false);
});

const SITE: QuestionBlock = {
  kind: "question",
  id: "site-question",
  question: "Your product's website?",
  field: { kind: "url", placeholder: "yourproduct.com" },
  options: [{ label: "I'll describe it instead", description: "No site, or it's private" }],
};
const urlField = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Your product's website?" });
const typeUrl = (text: string) => fireEvent.input(urlField(), { target: { value: text } });

test("a website question puts its field first, keyed with a link, and its one option under it", () => {
  render(() => <QuestionCard block={SITE} state="open" onAnswer={vi.fn()} />);
  const rows = [...document.querySelectorAll<HTMLElement>(".question-row")];
  expect(rows).toHaveLength(2);
  expect(rows[0]?.contains(urlField())).toBe(true);
  expect(rows[0]?.querySelector(".question-key svg")).toBeTruthy();
  expect(urlField().placeholder).toBe("yourproduct.com");
  expect(urlField().getAttribute("inputmode")).toBe("url");
  expect(urlField().getAttribute("autocomplete")).toBe("off");
  expect(urlField().getAttribute("spellcheck")).toBe("false");
  // An address is the whole message: it may run to the longest one a site can carry.
  expect(urlField().maxLength).toBe(PRODUCT_URL_MAX_LENGTH);
  expect(option("I'll describe it instead").getAttribute("aria-keyshortcuts")).toBe("1");
  expect(rows[1]?.contains(option("I'll describe it instead"))).toBe(true);
  // The field is the owner's row: no second one for their own words, and no send until there are words.
  expect(screen.queryByRole("textbox", { name: "Your own answer or request" })).toBeNull();
  expect(sendButton()).toBeNull();
});

test("an address that is not a public website keeps its words and says so, until the next try", () => {
  const onAnswer = vi.fn(async () => true);
  render(() => <QuestionCard block={SITE} state="open" onAnswer={onAnswer} />);
  typeUrl("https://user:secret@example.com");
  expect(sendButton()).toBeTruthy();
  fireEvent.keyDown(urlField(), { key: "Enter" });
  expect(onAnswer).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toBe("Use a public website address.");
  expect(urlField().value).toBe("https://user:secret@example.com");
  expect(urlField().readOnly).toBe(false);
  // The field itself carries the refusal, for whoever reaches it after the alert.
  expect(urlField().getAttribute("aria-invalid")).toBe("true");
  expect(urlField().getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  typeUrl("example.com");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(urlField().getAttribute("aria-invalid")).toBeNull();
  expect(urlField().getAttribute("aria-describedby")).toBeNull();
});

test("the caller's own refusal reads in the card; any other failure reads as before", async () => {
  const onAnswer = vi
    .fn<(answer: QuestionAnswer) => Promise<boolean>>()
    .mockRejectedValueOnce(new QuestionAnswerError())
    .mockRejectedValueOnce(new Error("x"));
  render(() => <QuestionCard block={SITE} state="open" onAnswer={onAnswer} />);
  typeUrl("acme.example");
  fireEvent.keyDown(urlField(), { key: "Enter" });
  await flush(2);
  expect(screen.getByRole("alert").textContent).toBe("Use a public website address.");
  expect(urlField().value).toBe("https://acme.example/");
  fireEvent.keyDown(urlField(), { key: "Enter" });
  await flush(2);
  expect(screen.getByRole("alert").textContent).toBe("Couldn’t send. Try again.");
  // A send that failed is no fault of the address: described, not invalid.
  expect(urlField().getAttribute("aria-invalid")).toBeNull();
  expect(urlField().getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
  expect(onAnswer).toHaveBeenCalledTimes(2);
  expect(onAnswer).toHaveBeenLastCalledWith({ selected: [], text: "https://acme.example/" });
});

test("a tracking link is cleaned and sent as the address: Enter sends, Shift+Enter does not", async () => {
  const answer = pendingAnswer();
  render(() => <QuestionCard block={SITE} state="open" onAnswer={answer.onAnswer} />);
  typeUrl("  https://Acme.example/?utm_source=x ");
  fireEvent.keyDown(urlField(), { key: "Enter", shiftKey: true });
  fireEvent.keyDown(urlField(), { key: "Enter", isComposing: true });
  expect(answer.onAnswer).not.toHaveBeenCalled();
  fireEvent.keyDown(urlField(), { key: "Enter" });
  expect(answer.onAnswer).toHaveBeenCalledExactlyOnceWith({
    selected: [],
    text: "https://acme.example/",
  });
  // Sending, the field shows the address as it went out, and its key is the pick.
  expect(urlField().value).toBe("https://acme.example/");
  expect(urlField().readOnly).toBe(true);
  const row = urlField().closest<HTMLElement>(".question-own-clip");
  expect(row?.querySelector(".question-key")?.hasAttribute("data-picked")).toBe(true);
  expect(row?.hasAttribute("data-dim")).toBe(false);
  expect(option("I'll describe it instead").hasAttribute("data-dim")).toBe(true);
  fireEvent.click(option("I'll describe it instead"));
  expect(answer.onAnswer).toHaveBeenCalledOnce();
  answer.settle();
  await flush(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the one option still answers by digit 1, but a digit typed into the field is a character", () => {
  const onAnswer = vi.fn(async () => true);
  render(() => <QuestionCard block={SITE} state="open" onAnswer={onAnswer} />);
  fireEvent.keyDown(urlField(), { key: "1" });
  expect(onAnswer).not.toHaveBeenCalled();
  fireEvent.keyDown(option("I'll describe it instead"), { key: "1" });
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ selected: [0] });
});

test("words with whitespace inside are never an address, though the URL parser would take them", () => {
  // As the parser has them: a page of the site named by the words, or two words joined into one host.
  expect(siteAddress("acme.example/ a CRM for sales teams")).toBeNull();
  expect(siteAddress("acme.example\ncrm")).toBeNull();
  expect(siteAddress("acme.example\tcrm")).toBeNull();
  expect(siteAddress("  https://Acme.example/pricing?utm_source=x ")).toBe(
    "https://acme.example/pricing",
  );

  const onAnswer = vi.fn(async () => true);
  render(() => <QuestionCard block={SITE} state="open" onAnswer={onAnswer} />);
  typeUrl("acme.example/ a CRM for sales teams");
  fireEvent.keyDown(urlField(), { key: "Enter" });
  expect(onAnswer).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toBe("Use a public website address.");
  expect(urlField().value).toBe("acme.example/ a CRM for sales teams");
});

test("a pick on a website question goes alone: what the field holds is an address, not words", async () => {
  const onAnswer = vi.fn(async () => true);
  render(() => <QuestionCard block={SITE} state="open" onAnswer={onAnswer} />);
  typeUrl("acme.ex");
  fireEvent.click(option("I'll describe it instead"));
  await flush(2);
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ selected: [0] });
});

test("answered with an address, the field's row keeps it; answered with the option, the field folds", () => {
  const view = renderWithProps(QuestionCard, {
    block: { ...SITE, answer: { selected: [] } },
    state: "answered",
    reply: "https://acme.example/",
    onAnswer: vi.fn(),
  });
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("radio")).toBeNull();
  const field = () => document.querySelector<HTMLElement>(".question-field");
  expect(field()?.hasAttribute("data-folded")).toBe(false);
  expect(field()?.querySelector(".question-own-words")?.textContent).toBe("https://acme.example/");
  expect(field()?.querySelector(".question-key")?.hasAttribute("data-picked")).toBe(true);
  expect(card()?.hasAttribute("data-bare")).toBe(false);

  view.setProps({
    block: { ...SITE, answer: { selected: [0] } },
    reply: "I'll describe it instead",
  });
  expect(field()?.hasAttribute("data-folded")).toBe(true);
  expect(option("I'll describe it instead").getAttribute("aria-checked")).toBe("true");
});

test("without an own-words row, the options are the whole card", () => {
  render(() => <QuestionCard block={QUESTION} state="open" ownWords={false} onAnswer={vi.fn()} />);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(document.querySelector(".question-own")).toBeNull();
  expect(document.querySelectorAll(".question-row")).toHaveLength(3);
});

test("a pick the caller keeps folds the card as a stored one would, and its kept row asks to choose again", async () => {
  const onReopen = vi.fn();
  const view = renderWithProps(QuestionCard, {
    block: QUESTION,
    state: "open",
    ownWords: false,
    onAnswer: vi.fn(async () => true),
    onReopen,
  });
  option("Deep dive").focus();
  fireEvent.click(option("Deep dive"));
  await flush(2);
  view.setProps({ answer: { selected: [1] } });
  expect(card()?.dataset.state).toBe("answered");
  // Focus stays on the kept row: it is still there, and the way back.
  expect(document.activeElement).toBe(option("Deep dive"));
  expect(screen.getAllByRole("radio").map((row) => row.textContent)).toEqual([
    "2Deep diveEvery detail, with sources",
  ]);
  const kept = option("Deep dive");
  expect(kept.getAttribute("aria-checked")).toBe("true");
  expect(kept.getAttribute("aria-disabled")).toBeNull();
  expect(kept.tabIndex).toBe(0);
  expect(keyOf(kept)?.hasAttribute("data-picked")).toBe(true);
  expect(document.querySelectorAll(".question-row[data-folded]")).toHaveLength(2);

  fireEvent.keyDown(kept, { key: "Enter" });
  expect(onReopen).toHaveBeenCalledOnce();
  fireEvent.click(kept);
  expect(onReopen).toHaveBeenCalledTimes(2);
  // Disabled, the kept row is no way back.
  view.setProps({ disabled: true });
  expect(option("Deep dive").getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(option("Deep dive"));
  expect(onReopen).toHaveBeenCalledTimes(2);

  // The pick cleared, the card opens again with nothing chosen.
  view.setProps({ disabled: false, answer: undefined });
  expect(card()?.dataset.state).toBe("open");
  expect(screen.getAllByRole("radio")).toHaveLength(3);
  expect(
    screen.getAllByRole("radio").every((row) => row.getAttribute("aria-checked") === "false"),
  ).toBe(true);
  expect(document.querySelectorAll(".question-row[data-folded]")).toHaveLength(0);
});

/** The rules a selector heads, as written in question.css. */
function rule(selector: string): string {
  const at = questionStyles.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return questionStyles.slice(at, questionStyles.indexOf("}", at));
}

test("in forced colors, a focused field is outlined, since its fill and inset line are gone", () => {
  const forced = questionStyles.slice(questionStyles.indexOf("@media (forced-colors: active)"));
  expect(forced).toMatch(
    /\.question-card\[data-state="open"\] \.question-own-clip:focus-within \{\s+outline: 2px solid currentColor;/,
  );
});

test("the styles keep entrances, the open width and the badges' give where they belong", () => {
  // Only an arriving card animates; the history sits still.
  expect(questionStyles).not.toMatch(/\.question-card\[data-state="open"\] \{[^}]*animation/);
  expect(rule('.question-card[data-state="open"][data-entering]')).toContain("animation:");
  // The open width belongs to the open state alone and eases away with the fold.
  expect(rule(".question-card::before")).toContain("inline-size: 0;");
  expect(rule(".question-card::before")).toContain("transition: inline-size");
  expect(rule('.question-card[data-state="open"]::before')).toContain("inline-size: calc(440px");
  // The compact keyboard key retains its neutral fill and visible edge.
  const key = rule(".question-key");
  expect(key).toContain("font: 700 11px / 1 var(--font);");
  expect(key).toContain("background: color-mix(in srgb, var(--ink) var(--key-tint), transparent);");
  expect(key).toContain("border: 1px solid var(--line);");
  // It gives under a press, pointer or keyboard, and that give is motion, kept out of reduced motion.
  const motion = questionStyles.slice(
    questionStyles.indexOf("@media (prefers-reduced-motion: no-preference)"),
  );
  expect(motion).toMatch(
    /:is\(:active, \[data-pressed\]\)\s+\.question-key:not\(\[data-picked\]\) \{\s+scale: 0\.88;/,
  );
  expect(questionStyles.slice(0, questionStyles.indexOf("@media"))).not.toContain("scale: 0.88");
});
