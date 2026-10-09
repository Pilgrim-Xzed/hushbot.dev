import { render, screen } from "@solidjs/testing-library";
import { createSignal, onCleanup, onMount } from "solid-js";
import { expect, test } from "vitest";
import { Keyed } from "./keyed";

function Leaf(props: { value: unknown; log: string[] }) {
  onMount(() => props.log.push(`mount:${String(props.value)}`));
  onCleanup(() => props.log.push(`unmount:${String(props.value)}`));
  return <output>{String(props.value)}</output>;
}

test("remounts on every key change, including falsy keys, and never on the same key", () => {
  const log: string[] = [];
  const [key, setKey] = createSignal<unknown>("a");
  render(() => <Keyed by={key}>{(value) => <Leaf value={value} log={log} />}</Keyed>);
  const first = screen.getByRole("status");
  expect(first.textContent).toBe("a");

  setKey("a");
  expect(screen.getByRole("status")).toBe(first);

  setKey(0);
  const second = screen.getByRole("status");
  expect(second).not.toBe(first);
  expect(second.textContent).toBe("0");

  setKey("");
  setKey(null);
  setKey(false);
  expect(screen.getByRole("status")).not.toBe(second);
  expect(log).toEqual([
    "mount:a",
    "unmount:a",
    "mount:0",
    "unmount:0",
    "mount:",
    "unmount:",
    "mount:null",
    "unmount:null",
    "mount:false",
  ]);
});

test("keys by identity, so an equal but new object remounts", () => {
  const log: string[] = [];
  const bot = { id: "b" };
  const [key, setKey] = createSignal(bot);
  render(() => <Keyed by={key}>{(value) => <Leaf value={value.id} log={log} />}</Keyed>);
  setKey(bot);
  expect(log).toEqual(["mount:b"]);
  setKey({ id: "b" });
  expect(log).toEqual(["mount:b", "unmount:b", "mount:b"]);
});
