import { createHash } from "node:crypto";
import type { CmoHoldingRole, CmoRole, CmoSectionKey, CmoStructureKey } from "@hush/contracts";
import {
  CMO_HOLDING_ROLES,
  CMO_PAGE_TITLES,
  CMO_ROLES,
  CMO_SECTIONS,
  findBotTemplate,
  isCmoSectionKey,
  PAGE_DEPTH_MAX,
} from "@hush/contracts";
import type { Page } from "./domain.js";

/*
 * The CMO Space's structure, pure: which ids its sections and fixed pages
 * have, where each belongs, and the plan that brings a Space there. Ids are
 * derived from the Space id, never stored, so a lookup needs no column and
 * works before any upgrade.
 *
 * The id namespace is not scoped by template: a second template must use its
 * own namespace before it ships (a test pins BOT_TEMPLATE_IDS to ["cmo"]).
 */

const sha256 = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** A template page's id: its slot is its index in the kit (`CMO_ROLES` for the CMO). */
export function templatePageId(spaceId: string, slot: number): string {
  return sha256(["hush-template-page", spaceId, slot]);
}

export function cmoSectionId(spaceId: string, key: CmoSectionKey): string {
  return sha256(["hush-cmo-section", spaceId, key]);
}

export function cmoPageId(spaceId: string, role: CmoRole): string {
  return templatePageId(spaceId, CMO_ROLES.indexOf(role));
}

export interface CmoStructure {
  sections: Record<CmoSectionKey, string>;
  roles: Record<CmoRole, string>;
  /** Every structure page's id, to its key. */
  keys: ReadonlyMap<string, CmoStructureKey>;
}

const STRUCTURES_KEPT = 64;
const structures = new Map<string, CmoStructure>();

/** The Space's structure ids, memoized for the most recently used Spaces. */
export function cmoStructure(spaceId: string): CmoStructure {
  const cached = structures.get(spaceId);
  if (cached) {
    // Most recently used last, so the oldest is the first to go.
    structures.delete(spaceId);
    structures.set(spaceId, cached);
    return cached;
  }
  const keys = new Map<string, CmoStructureKey>();
  const sections = {} as Record<CmoSectionKey, string>;
  const roles = {} as Record<CmoRole, string>;
  for (const section of CMO_SECTIONS) {
    sections[section.key] = cmoSectionId(spaceId, section.key);
    keys.set(sections[section.key], section.key);
  }
  for (const role of CMO_ROLES) {
    roles[role] = cmoPageId(spaceId, role);
    keys.set(roles[role], role);
  }
  const structure: CmoStructure = { sections, roles, keys };
  structures.set(spaceId, structure);
  if (structures.size > STRUCTURES_KEPT) {
    const oldest = structures.keys().next().value;
    if (oldest !== undefined) structures.delete(oldest);
  }
  return structure;
}

/** A section's or fixed page's key, or null for any other page. */
export function cmoKeyOf(page: Pick<Page, "id" | "spaceId">): CmoStructureKey | null {
  return cmoStructure(page.spaceId).keys.get(page.id) ?? null;
}

/** The title a section or fixed page always carries. */
export function cmoCanonicalTitle(key: CmoStructureKey): string {
  if (isCmoSectionKey(key)) {
    return CMO_SECTIONS.find((section) => section.key === key)?.title ?? key;
  }
  return CMO_PAGE_TITLES[key];
}

/** Whether the Space holds any structure page: it is a CMO Space, upgraded or not. */
export function isCmoSpace(spaceId: string, pages: readonly Pick<Page, "id">[]): boolean {
  const { keys } = cmoStructure(spaceId);
  return pages.some((page) => keys.has(page.id));
}

const isHolding = (key: CmoStructureKey): key is CmoHoldingRole =>
  (CMO_HOLDING_ROLES as readonly string[]).includes(key);

/**
 * The holding fixed page a page sits in (itself included): the nearest fixed
 * page above it, when that one holds pages. Null under a section directly,
 * under any other fixed page, at the root, or for a page not in the list.
 */
export function holdingRoleOf(
  spaceId: string,
  pages: readonly Page[],
  pageId: string,
): CmoHoldingRole | null {
  const { keys } = cmoStructure(spaceId);
  const byId = new Map(pages.map((page) => [page.id, page]));
  let current = byId.get(pageId);
  // Bounded by the page count, so even a corrupt cycle ends.
  for (let steps = 0; current && steps <= pages.length; steps += 1) {
    const key = keys.get(current.id);
    if (key) return isHolding(key) ? key : null;
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return null;
}

/** Whether the page sits strictly below the Space's Media page. */
export function isUnderMedia(spaceId: string, pages: readonly Page[], pageId: string): boolean {
  const media = cmoPageId(spaceId, "media");
  const byId = new Map(pages.map((page) => [page.id, page]));
  const page = byId.get(pageId);
  let parentId = page ? page.parentId : null;
  for (let steps = 0; parentId !== null && steps <= pages.length; steps += 1) {
    if (parentId === media) return true;
    parentId = byId.get(parentId)?.parentId ?? null;
  }
  return false;
}

/**
 * How many fixed children lead a parent's list in a CMO Space: the four
 * sections at the root, a section's fixed pages, none elsewhere.
 */
export function fixedChildCount(spaceId: string, parentId: string | null): number {
  if (parentId === null) return CMO_SECTIONS.length;
  const key = cmoStructure(spaceId).keys.get(parentId);
  const section = key ? CMO_SECTIONS.find((entry) => entry.key === key) : undefined;
  return section?.roles.length ?? 0;
}

/**
 * Every section and fixed page as a new Space starts: sections at the root
 * (positions 0–3, their purpose as the body), then each fixed page under its
 * section in table order, parents first. Built field by field: a kit object
 * is never spread into a page.
 */
export function cmoStructurePages(input: { teamId: string; spaceId: string; at: Date }): Page[] {
  const kit = findBotTemplate("cmo")?.pages ?? [];
  const page = (fields: Pick<Page, "id" | "parentId" | "title" | "body" | "position">): Page => ({
    id: fields.id,
    teamId: input.teamId,
    spaceId: input.spaceId,
    parentId: fields.parentId,
    title: fields.title,
    body: fields.body,
    position: fields.position,
    revision: 1,
    updatedBy: "owner",
    createdAt: input.at,
    updatedAt: input.at,
  });
  const sections = CMO_SECTIONS.map((section, position) =>
    page({
      id: cmoSectionId(input.spaceId, section.key),
      parentId: null,
      title: section.title,
      body: `${section.purpose}\n`,
      position,
    }),
  );
  const fixed = CMO_SECTIONS.flatMap((section) =>
    section.roles.map((role, position) => {
      const starter = kit[CMO_ROLES.indexOf(role)];
      return page({
        id: cmoPageId(input.spaceId, role),
        parentId: cmoSectionId(input.spaceId, section.key),
        title: CMO_PAGE_TITLES[role],
        body: starter?.body ?? "",
        position,
      });
    }),
  );
  return [...sections, ...fixed];
}

export interface CmoPlan {
  create: Page[];
  move: { page: Page; parentId: string | null; position: number }[];
  retitle: { page: Page; title: string }[];
}

const STRAY_TITLE = /^(?:Articles|Video)\//;

const bySiblingOrder = (a: Page, b: Page): number =>
  a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Whether every section sits at the root and every fixed page directly under its section. */
function isStructured(spaceId: string, byId: ReadonlyMap<string, Page>): boolean {
  const structure = cmoStructure(spaceId);
  return CMO_SECTIONS.every(
    (section) =>
      byId.get(structure.sections[section.key])?.parentId === null &&
      section.roles.every(
        (role) => byId.get(structure.roles[role])?.parentId === structure.sections[section.key],
      ),
  );
}

/**
 * Whether planning needs the ledger's page bindings: the Space is not yet
 * structured and holds a root page whose title alone does not say whether it
 * is an article or video plan.
 */
export function cmoPlanNeedsLedger(spaceId: string, pages: readonly Page[]): boolean {
  const byId = new Map(pages.map((page) => [page.id, page]));
  if (isStructured(spaceId, byId)) return false;
  const { keys } = cmoStructure(spaceId);
  return pages.some(
    (page) => page.parentId === null && !keys.has(page.id) && !STRAY_TITLE.test(page.title),
  );
}

/**
 * What brings a CMO Space to its structure: missing sections and fixed pages
 * created (dated as the Space), sections first at the root, each section's
 * fixed pages first in table order, root articles and video plans
 * (`boundPageIds`, or an `Articles/` or `Video/` title) filed at the end of
 * Media when they fit, pages too deep lifted, and canonical titles restored.
 * Deterministic and idempotent: a structured Space plans nothing.
 */
export function planCmoStructure(input: {
  teamId: string;
  spaceId: string;
  spaceCreatedAt: Date;
  pages: readonly Page[];
  boundPageIds: ReadonlySet<string>;
}): CmoPlan {
  const { spaceId } = input;
  const structure = cmoStructure(spaceId);
  const existing = new Map(input.pages.map((page) => [page.id, page]));
  const create = cmoStructurePages({
    teamId: input.teamId,
    spaceId,
    at: input.spaceCreatedAt,
  }).filter((page) => !existing.has(page.id));
  const all = [...input.pages, ...create];
  const byId = new Map(all.map((page) => [page.id, page]));
  const parentOf = (page: Page): string | null =>
    page.parentId !== null && byId.has(page.parentId) ? page.parentId : null;

  // Children lists as they stand, each in sibling order.
  const childrenNow = new Map<string | null, Page[]>();
  for (const page of [...input.pages].sort(bySiblingOrder)) {
    const parent = parentOf(page);
    childrenNow.set(parent, [...(childrenNow.get(parent) ?? []), page]);
  }
  const heightOf = (page: Page, seen = new Set<string>()): number => {
    if (seen.has(page.id)) return 1;
    seen.add(page.id);
    const children = childrenNow.get(page.id) ?? [];
    return 1 + Math.max(0, ...children.map((child) => heightOf(child, seen)));
  };

  // Where each page goes: structure pages to their places, fitting root strays
  // to Media, everything else under the parent it has.
  const media = structure.roles.media;
  const strays = (childrenNow.get(null) ?? []).filter(
    (page) =>
      !structure.keys.has(page.id) &&
      (input.boundPageIds.has(page.id) || STRAY_TITLE.test(page.title)) &&
      2 + heightOf(page) <= PAGE_DEPTH_MAX,
  );
  const strayIds = new Set(strays.map((page) => page.id));
  const target = new Map<string, string | null>();
  for (const page of all) {
    const key = structure.keys.get(page.id);
    if (key === undefined) target.set(page.id, strayIds.has(page.id) ? media : parentOf(page));
    else if (isCmoSectionKey(key)) target.set(page.id, null);
    else {
      const section = CMO_SECTIONS.find((entry) => entry.roles.includes(key));
      target.set(page.id, section ? structure.sections[section.key] : null);
    }
  }

  // Ordered children under each new parent: fixed first in table order, the
  // rest in the order they had (strays after Media's own pages).
  const ordered = new Map<string | null, Page[]>();
  const place = (parent: string | null, page: Page) =>
    ordered.set(parent, [...(ordered.get(parent) ?? []), page]);
  for (const section of CMO_SECTIONS) {
    const sectionPage = byId.get(structure.sections[section.key]);
    if (sectionPage) place(null, sectionPage);
    for (const role of section.roles) {
      const fixed = byId.get(structure.roles[role]);
      if (fixed) place(structure.sections[section.key], fixed);
    }
  }
  const others = [...input.pages]
    .filter((page) => !structure.keys.has(page.id) && !strayIds.has(page.id))
    .sort(bySiblingOrder);
  for (const page of others) place(target.get(page.id) ?? null, page);
  for (const page of strays) place(media, page);

  // Lift any page past the depth limit to its ancestor one level above the
  // limit, appended there; top-down, so each ancestor is already final.
  const depthOf = (id: string): number => {
    let depth = 1;
    let parent = target.get(id) ?? null;
    for (let steps = 0; parent !== null && steps <= all.length; steps += 1) {
      depth += 1;
      parent = target.get(parent) ?? null;
    }
    return depth;
  };
  const ancestorAt = (id: string, depth: number): string | null => {
    const chain: string[] = [];
    let parent = target.get(id) ?? null;
    for (let steps = 0; parent !== null && steps <= all.length; steps += 1) {
      chain.unshift(parent);
      parent = target.get(parent) ?? null;
    }
    return chain[depth - 1] ?? null;
  };
  const queue: (string | null)[] = [null];
  for (let parent = queue.shift(); parent !== undefined; parent = queue.shift()) {
    for (const child of [...(ordered.get(parent) ?? [])]) {
      if (depthOf(child.id) > PAGE_DEPTH_MAX) {
        const lifted = ancestorAt(child.id, PAGE_DEPTH_MAX - 1);
        ordered.set(
          parent,
          (ordered.get(parent) ?? []).filter((page) => page.id !== child.id),
        );
        target.set(child.id, lifted);
        place(lifted, child);
      }
      if (!queue.includes(child.id)) queue.push(child.id);
    }
  }

  // Positions: dense per list, which a structured Space already has.
  const position = new Map<string, number>();
  for (const [, children] of ordered) {
    for (const [index, child] of children.entries()) position.set(child.id, index);
  }
  const move: CmoPlan["move"] = [];
  for (const page of input.pages) {
    const parentId = target.get(page.id) ?? null;
    const at = position.get(page.id) ?? page.position;
    if (page.parentId !== parentId || page.position !== at) {
      move.push({ page, parentId, position: at });
    }
  }
  const created = create.map((page) => ({
    ...page,
    parentId: target.get(page.id) ?? null,
    position: position.get(page.id) ?? page.position,
  }));
  const retitle: CmoPlan["retitle"] = [];
  for (const page of input.pages) {
    const key = structure.keys.get(page.id);
    if (key === undefined) continue;
    const title = cmoCanonicalTitle(key);
    if (page.title !== title) retitle.push({ page, title });
  }
  return { create: created, move, retitle };
}
