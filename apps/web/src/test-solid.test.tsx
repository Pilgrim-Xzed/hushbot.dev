import { screen } from "@solidjs/testing-library";
import { createEffect, on } from "solid-js";
import { expect, test } from "vitest";
import { flush, renderWithProps } from "./test-solid";

function Row(props: { label: string; count: number; onLabel?: (label: string) => void }) {
  createEffect(
    on(
      () => props.label,
      (label) => props.onLabel?.(label),
    ),
  );
  return (
    <p>
      {props.label}: {props.count}
    </p>
  );
}

test("renders the initial props and applies later changes in place", () => {
  const labels: string[] = [];
  const view = renderWithProps(Row, { label: "Bots", count: 1, onLabel: (l) => labels.push(l) });
  const row = screen.getByText("Bots: 1");
  view.setProps({ count: 2 });
  expect(row.textContent).toBe("Bots: 2");
  expect(screen.getByText("Bots: 2")).toBe(row);
  // An unchanged key does not notify what read it.
  expect(labels).toEqual(["Bots"]);
  view.setProps({ label: "Spaces" });
  expect(row.textContent).toBe("Spaces: 2");
  expect(labels).toEqual(["Bots", "Spaces"]);
  view.unmount();
  expect(screen.queryByText("Spaces: 2")).toBeNull();
});

test("flush lets a resolved promise land", async () => {
  let landed = false;
  void Promise.resolve().then(() => {
    landed = true;
  });
  expect(landed).toBe(false);
  await flush();
  expect(landed).toBe(true);
});
