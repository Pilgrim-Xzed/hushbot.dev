import { PAGE_BODY_MAX_LENGTH, PAGE_TITLE_MAX_LENGTH } from "@hush/contracts";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "./markdown";
import { PAGE_TEMPLATES } from "./page-templates";

afterEach(cleanup);

describe("PAGE_TEMPLATES", () => {
  it("offers six templates in order, each with its own id", () => {
    expect(PAGE_TEMPLATES.map((template) => template.name)).toEqual([
      "Your guide to pages",
      "To-do list",
      "Project tracker",
      "Weekly update",
      "Meeting notes",
      "Reading list",
    ]);
    const ids = PAGE_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("names fit a page title and bodies fit a page", () => {
    for (const template of PAGE_TEMPLATES) {
      expect(template.name.trim()).toBe(template.name);
      expect(template.name.length).toBeLessThanOrEqual(PAGE_TITLE_MAX_LENGTH);
      expect(template.body.trim()).not.toBe("");
      expect(template.body.length).toBeLessThanOrEqual(PAGE_BODY_MAX_LENGTH);
    }
  });

  it("colors each icon from a token", () => {
    const tones = new Set(["accent", "success", "warning", "danger", "ink"]);
    for (const template of PAGE_TEMPLATES) expect(tones.has(template.tone)).toBe(true);
  });

  it("is plain markdown: no links, images or HTML, so it fetches and opens nothing", () => {
    for (const template of PAGE_TEMPLATES) {
      expect(template.body).not.toMatch(/[<>]\w|\]\(|!\[|https?:|mailto:/);
      const { container, unmount } = render(createElement(Markdown, { source: template.body }));
      expect(container.querySelector("a, img, script, iframe")).toBeNull();
      expect(container.querySelector("h3")).not.toBeNull();
      unmount();
    }
  });

  it("renders its tasks as read-only checkboxes", () => {
    const todo = PAGE_TEMPLATES.find((template) => template.id === "todo");
    const { container } = render(createElement(Markdown, { source: todo?.body ?? "" }));
    const boxes = [...container.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    expect(boxes.map((box) => box.checked)).toEqual([false, false, false, true]);
    expect(boxes.every((box) => box.disabled)).toBe(true);
  });
});
