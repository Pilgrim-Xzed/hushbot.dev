import { TEAM_NAME_MAX_LENGTH } from "@hush/contracts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { suggestTeamNames } from "./lib/team-names";
import { TeamSetup } from "./screens/TeamSetup";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
});

const first = () => 0;

function suggestionButtons() {
  return screen
    .getAllByRole("button")
    .filter((button) => button.classList.contains("team-suggestion"));
}

test("the team step opens with a suggested name, selected, and two alternatives", () => {
  const onCreate = vi.fn(async (_name: string) => {});
  render(<TeamSetup onCreate={onCreate} random={first} />);
  const input = screen.getByLabelText<HTMLInputElement>("Workspace name");
  const create = screen.getByRole<HTMLButtonElement>("button", { name: "Create workspace" });
  const [suggested, ...others] = suggestTeamNames(3, first);

  expect(input.value).toBe(suggested);
  expect(document.activeElement).toBe(input);
  // The whole name is selected: Enter accepts it, typing replaces it.
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(input.value.length);
  expect(input.maxLength).toBe(TEAM_NAME_MAX_LENGTH);
  expect(create.disabled).toBe(false);
  expect(suggestionButtons().map((button) => button.textContent)).toEqual(others);
  expect(onCreate).not.toHaveBeenCalled();
});

test("picking an alternative swaps it with the name in the field", () => {
  render(<TeamSetup onCreate={async () => {}} random={first} />);
  const input = screen.getByLabelText<HTMLInputElement>("Workspace name");
  const [suggested, alternative] = suggestTeamNames(3, first);
  if (!suggested || !alternative) throw new Error("Expected suggestions");

  fireEvent.click(screen.getByRole("button", { name: alternative }));

  expect(input.value).toBe(alternative);
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(alternative.length);
  const shown = suggestionButtons().map((button) => button.textContent);
  expect(shown).toContain(suggested);
  expect(shown).not.toContain(alternative);
});

test("the die in the field rolls a fresh name and fresh alternatives", () => {
  render(<TeamSetup onCreate={async () => {}} random={first} />);
  const input = screen.getByLabelText<HTMLInputElement>("Workspace name");
  const before = suggestTeamNames(3, first);
  fireEvent.change(input, { target: { value: "My own name" } });

  fireEvent.click(screen.getByRole("button", { name: "Another name" }));

  // Rolling is an explicit ask for a new name, so it replaces even a typed one.
  expect(input.value).not.toBe("My own name");
  expect(before).not.toContain(input.value);
  const shown = suggestionButtons().map((button) => button.textContent);
  expect(shown).toHaveLength(2);
  expect(shown.some((name) => before.includes(name))).toBe(false);
  expect(document.activeElement).toBe(input);
  expect(input.selectionStart).toBe(0);
  expect(input.selectionEnd).toBe(input.value.length);
});

test("a typed name keeps the suggestions on offer", () => {
  render(<TeamSetup onCreate={async () => {}} random={first} />);
  const input = screen.getByLabelText<HTMLInputElement>("Workspace name");
  fireEvent.change(input, { target: { value: "Back Office" } });

  expect(suggestionButtons()).toHaveLength(2);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create workspace" }).disabled).toBe(
    false,
  );
});

test("creating trims the name, blocks repeats while busy, and keeps it after a failure", async () => {
  let rejectCreate: (error: Error) => void = () => {};
  const onCreate = vi
    .fn<(name: string) => Promise<void>>()
    .mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectCreate = reject;
        }),
    )
    .mockResolvedValue(undefined);
  render(<TeamSetup onCreate={onCreate} random={first} />);
  const input = screen.getByLabelText<HTMLInputElement>("Workspace name");
  const create = screen.getByRole<HTMLButtonElement>("button", { name: "Create workspace" });
  const form = input.form;
  if (!form) throw new Error("The team name must belong to a form.");

  fireEvent.change(input, { target: { value: "   " } });
  fireEvent.submit(form);
  expect(onCreate).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: "  Night Shift  " } });
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(onCreate).toHaveBeenCalledExactlyOnceWith("Night Shift");
  expect(create.disabled).toBe(true);
  expect(input.readOnly).toBe(true);

  await act(async () => {
    rejectCreate(new Error("Offline create failure"));
  });

  expect(screen.getByRole("alert").textContent).toBe("Something went wrong.");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.value).toBe("  Night Shift  ");
  expect(create.disabled).toBe(false);

  fireEvent.change(input, { target: { value: "Night Shift" } });
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => {
    fireEvent.submit(form);
  });
  expect(onCreate).toHaveBeenCalledTimes(2);
});
