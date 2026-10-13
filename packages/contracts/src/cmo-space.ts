import * as z from "zod";

/**
 * The CMO Space's fixed structure: four sections at the top, each holding
 * fixed pages whose titles and places never change. Pure data; the ids of
 * these pages derive from the Space id and their key (core/cmo-structure.ts).
 */
export const CMO_SECTION_KEYS = ["strategy", "channels", "content", "measure"] as const;
export type CmoSectionKey = (typeof CMO_SECTION_KEYS)[number];

/** Fixed pages; the index is the id slot. Append only, never reorder. */
export const CMO_ROLES = [
  "brief",
  "campaign",
  "results",
  "voice",
  "site",
  "search",
  "geo",
  "communities",
  "social",
  "fixes",
  "media",
  "creators",
  "competitors",
  "experiments",
] as const;
export type CmoRole = (typeof CMO_ROLES)[number];

/** A section's or fixed page's key, as the wire's `role` carries it. */
export const CmoStructureKeySchema = z.enum([...CMO_SECTION_KEYS, ...CMO_ROLES]);
export type CmoStructureKey = z.infer<typeof CmoStructureKeySchema>;

export type CmoSection = {
  key: CmoSectionKey;
  title: string;
  /** The section page's one-line body, shown under its heading. */
  purpose: string;
  /** Its fixed pages, in order. */
  roles: readonly CmoRole[];
};

export const CMO_SECTIONS: readonly CmoSection[] = [
  {
    key: "strategy",
    title: "Strategy",
    purpose: "Who it’s for, how it sounds, and the plan.",
    roles: ["brief", "voice", "campaign", "competitors"],
  },
  {
    key: "channels",
    title: "Channels",
    purpose: "Where it shows up, and the rules there.",
    roles: ["search", "geo", "communities", "social", "creators"],
  },
  {
    key: "content",
    title: "Content",
    purpose: "Articles, video plans and site fixes.",
    roles: ["media", "fixes"],
  },
  {
    key: "measure",
    title: "Measure",
    purpose: "What happened, and what to try next.",
    roles: ["results", "site", "experiments"],
  },
];

/** The fixed pages new pages may go inside (page_write's `under`). */
export const CMO_HOLDING_ROLES = [
  "media",
  "campaign",
  "social",
  "communities",
  "search",
  "geo",
  "fixes",
  "creators",
  "competitors",
  "experiments",
] as const satisfies readonly CmoRole[];
export type CmoHoldingRole = (typeof CMO_HOLDING_ROLES)[number];

/** The section a fixed page sits in. */
export function cmoSectionOf(role: CmoRole): CmoSection {
  const section = CMO_SECTIONS.find((entry) => entry.roles.includes(role));
  if (!section) throw new Error("Unknown CMO role");
  return section;
}

export function isCmoSectionKey(key: string): key is CmoSectionKey {
  return (CMO_SECTION_KEYS as readonly string[]).includes(key);
}
