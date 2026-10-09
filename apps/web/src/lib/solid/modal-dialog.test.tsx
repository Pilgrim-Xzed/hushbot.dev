import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, test, vi } from "vitest";
import type { ModalDialogOptions } from "./modal-dialog";
import { createModalDialog } from "./modal-dialog";

function Sheet(props: Omit<ModalDialogOptions, "open" | "initialFocus"> & { open: boolean }) {
  let dialog: HTMLDialogElement | undefined;
  let primary: HTMLButtonElement | undefined;
  createModalDialog(() => dialog, {
    open: () => props.open,
    onRequestClose: () => props.onRequestClose(),
    initialFocus: () => primary,
    restoreFocus: props.restoreFocus,
  });
  return (
    <dialog ref={dialog} aria-label="Sheet">
      <button type="button">Cancel</button>
      <button type="button" ref={primary}>
        Confirm
      </button>
    </dialog>
  );
}

function opener(): HTMLButtonElement {
  const button = document.createElement("button");
  button.textContent = "Open";
  document.body.append(button);
  button.focus();
  return button;
}

test("opens on mount with the open attribute where jsdom has no showModal, focusing the target", () => {
  const button = opener();
  const [open, setOpen] = createSignal(true);
  render(() => <Sheet open={open()} onRequestClose={() => setOpen(false)} />);
  const dialog = screen.getByRole("dialog", { name: "Sheet" });
  expect(dialog.hasAttribute("open")).toBe(true);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Confirm" }));

  setOpen(false);
  expect(dialog.hasAttribute("open")).toBe(false);
  expect(document.activeElement).toBe(button);

  setOpen(true);
  expect(dialog.hasAttribute("open")).toBe(true);
  button.remove();
});

test("uses showModal and close when the browser has them", () => {
  const showModal = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
  const close = vi.fn(function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  });
  Object.assign(HTMLDialogElement.prototype, { showModal, close });
  try {
    const [open, setOpen] = createSignal(true);
    const view = render(() => <Sheet open={open()} onRequestClose={() => setOpen(false)} />);
    expect(showModal).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    view.unmount();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
  }
});

test("turns Escape's cancel into a request and leaves the decision to the owner", () => {
  const onRequestClose = vi.fn();
  render(() => <Sheet open onRequestClose={onRequestClose} />);
  const dialog = screen.getByRole("dialog");
  const cancel = new Event("cancel", { cancelable: true });
  dialog.dispatchEvent(cancel);
  expect(cancel.defaultPrevented).toBe(true);
  expect(onRequestClose).toHaveBeenCalledOnce();
  expect(dialog.hasAttribute("open")).toBe(true);
});

test("follows a close the browser did on its own, but not its own close", () => {
  const onRequestClose = vi.fn();
  const [open, setOpen] = createSignal(true);
  render(() => (
    <Sheet
      open={open()}
      onRequestClose={() => {
        onRequestClose();
        setOpen(false);
      }}
    />
  ));
  const dialog = screen.getByRole("dialog");
  dialog.removeAttribute("open");
  fireEvent(dialog, new Event("close"));
  expect(onRequestClose).toHaveBeenCalledOnce();
  // The owner closed it: a late native close event is not another request.
  fireEvent(dialog, new Event("close"));
  expect(onRequestClose).toHaveBeenCalledOnce();
});

test("can leave focus where the owner puts it", () => {
  const button = opener();
  const [open, setOpen] = createSignal(true);
  render(() => <Sheet open={open()} onRequestClose={() => setOpen(false)} restoreFocus={false} />);
  setOpen(false);
  expect(document.activeElement).not.toBe(button);
  button.remove();
});

test("does nothing while closed and closes on unmount", () => {
  const button = opener();
  const view = render(() => <Sheet open={false} onRequestClose={() => {}} />);
  expect(screen.getByRole("dialog", { hidden: true }).hasAttribute("open")).toBe(false);
  expect(document.activeElement).toBe(button);
  view.unmount();
  button.remove();
});
