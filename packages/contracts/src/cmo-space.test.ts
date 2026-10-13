import { describe, expect, it } from "vitest";
import { CMO_PAGE_TITLES } from "./bot-templates.js";
import {
  CMO_HOLDING_ROLES,
  CMO_ROLES,
  CMO_SECTION_KEYS,
  CMO_SECTIONS,
  CmoStructureKeySchema,
  cmoSectionOf,
  isCmoSectionKey,
} from "./cmo-space.js";
import { PageSummarySchema } from "./spaces.js";
import { DayKeySchema, localDateKey } from "./time-zone.js";

describe("the CMO Space's structure", () => {
  it("puts every fixed page in exactly one section, in table order", () => {
    expect(CMO_SECTIONS.map((section) => section.key)).toEqual(CMO_SECTION_KEYS);
    expect(CMO_SECTIONS.map((section) => [section.title, section.roles])).toEqual([
      ["Strategy", ["brief", "voice", "campaign", "competitors"]],
      ["Channels", ["search", "geo", "communities", "social", "creators"]],
      ["Content", ["media", "fixes"]],
      ["Measure", ["results", "site", "experiments"]],
    ]);
    const placed = CMO_SECTIONS.flatMap((section) => section.roles);
    expect([...placed].sort()).toEqual([...CMO_ROLES].sort());
    expect(new Set(placed).size).toBe(placed.length);
    for (const role of CMO_ROLES) {
      expect(cmoSectionOf(role).roles).toContain(role);
      expect(CMO_PAGE_TITLES[role]).toBeTruthy();
    }
    for (const section of CMO_SECTIONS) {
      expect(section.purpose.endsWith(".")).toBe(true);
      expect(section.purpose.length).toBeLessThanOrEqual(80);
    }
  });

  it("holds new pages only in fixed pages, and tells sections from roles", () => {
    for (const role of CMO_HOLDING_ROLES) expect(CMO_ROLES).toContain(role);
    expect(CMO_HOLDING_ROLES).not.toContain("brief");
    expect(CMO_HOLDING_ROLES).not.toContain("voice");
    expect(CMO_HOLDING_ROLES).toContain("media");
    expect(isCmoSectionKey("content")).toBe(true);
    expect(isCmoSectionKey("media")).toBe(false);
    expect(CmoStructureKeySchema.options).toEqual([...CMO_SECTION_KEYS, ...CMO_ROLES]);
  });

  it("carries a page's role on the wire when it has one, and reads pages without it", () => {
    const summary = {
      id: "page-a",
      spaceId: "space-a",
      parentId: null,
      title: "Example page",
      position: 0,
      revision: 1,
      updatedBy: "owner" as const,
      updatedAt: "2026-10-12T00:00:00.000Z",
    };
    expect(PageSummarySchema.parse(summary)).toEqual(summary);
    expect(PageSummarySchema.parse({ ...summary, role: "media" })).toEqual({
      ...summary,
      role: "media",
    });
    expect(PageSummarySchema.parse({ ...summary, role: "strategy" }).role).toBe("strategy");
    expect(PageSummarySchema.safeParse({ ...summary, role: "elsewhere" }).success).toBe(false);
  });
});

describe("DayKeySchema", () => {
  it("is the shape localDateKey returns", () => {
    expect(DayKeySchema.parse(localDateKey("2026-10-12T08:00:00.000Z", "UTC"))).toBe("2026-10-12");
    for (const bad of ["2026-1-02", "2026-10-12T00:00", "", "20261012"]) {
      expect(DayKeySchema.safeParse(bad).success).toBe(false);
    }
  });
});
