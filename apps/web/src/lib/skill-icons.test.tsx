import { SKILL_IDS } from "@hush/contracts/skills";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { pixelRuns, SKILL_ART, SKILL_ICON_GRID, SkillIcon } from "./skill-icons";

const TONES = ["accent", "success", "warning", "danger", "ink"];

afterEach(cleanup);

test("every library skill has its own icon", () => {
  expect(Object.keys(SKILL_ART).sort()).toEqual([...SKILL_IDS].sort());
  const maps = SKILL_IDS.map((id) => SKILL_ART[id].pixels.join("\n"));
  expect(new Set(maps).size).toBe(SKILL_IDS.length);
});

test("each icon is a full 16x16 map of tone, paper and empty cells with a token tone", () => {
  for (const id of SKILL_IDS) {
    const { tone, pixels } = SKILL_ART[id];
    expect(TONES).toContain(tone);
    expect(pixels).toHaveLength(SKILL_ICON_GRID);
    for (const row of pixels) expect(row).toMatch(/^[#o.]{16}$/);
    // Enough ink to read at a glance, and never a filled square.
    const inked = pixels.join("").replaceAll(".", "").length;
    expect(inked).toBeGreaterThan(30);
    expect(inked).toBeLessThan(SKILL_ICON_GRID * SKILL_ICON_GRID * 0.75);
  }
});

test("runs cover exactly the inked cells of a row", () => {
  expect(pixelRuns(["#oo.##", ".o#..."])).toEqual({
    tone: [
      { x: 0, y: 0, width: 1 },
      { x: 4, y: 0, width: 2 },
      { x: 2, y: 1, width: 1 },
    ],
    paper: [
      { x: 1, y: 0, width: 2 },
      { x: 1, y: 1, width: 1 },
    ],
  });
});

test("an icon draws crisp rects colored only by theme tokens and stays out of the accessibility tree", () => {
  for (const id of SKILL_IDS) {
    const { container } = render(<SkillIcon skillId={id} />);
    const svg = container.querySelector("svg");
    if (!svg) throw new Error("no svg");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("shape-rendering")).toBe("crispEdges");
    expect(svg.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(svg.getAttribute("data-tone")).toBe(SKILL_ART[id].tone);
    const layers = [...svg.querySelectorAll("g")];
    expect(layers.map((layer) => layer.style.fill)).toEqual([
      `var(--${SKILL_ART[id].tone})`,
      "var(--canvas)",
    ]);
    const cells = [...svg.querySelectorAll("rect")].reduce(
      (total, rect) => total + Number(rect.getAttribute("width")),
      0,
    );
    expect(cells).toBe(SKILL_ART[id].pixels.join("").replaceAll(".", "").length);
    cleanup();
  }
});
