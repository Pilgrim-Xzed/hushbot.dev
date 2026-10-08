import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { Shield } from "./Shield";

afterEach(() => {
  cleanup();
});

test("an unlabelled shield is decorative and outlined", () => {
  const { container } = render(<Shield />);
  const icon = container.querySelector("svg");
  expect(icon?.getAttribute("aria-hidden")).toBe("true");
  expect(icon?.querySelectorAll("path")).toHaveLength(1);
  expect(screen.queryByRole("img")).toBeNull();
});

test("a labelled shield is named and titled by its label", () => {
  render(<Shield label="Private inference" />);
  const mark = screen.getByRole("img", { name: "Private inference" });
  expect(mark.getAttribute("title")).toBe("Private inference");
  expect(mark.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  expect(mark.querySelectorAll("path")).toHaveLength(1);
});
