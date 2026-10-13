import * as z from "zod";

/**
 * Why an item waits for the owner instead of going out on its own: one list
 * of codes for the ledger, the Feed, the Library and decided cards.
 */

/**
 * The only values written to `MarketingItem.needs`, and exactly what the
 * database CHECK lists. Each is set only while the item is proposed.
 */
export const ITEM_NEEDS = [
  "first_post",
  "sensitive",
  "check",
  "budget",
  "paused",
  "missed",
  "stopped",
] as const;
export type ItemNeed = (typeof ITEM_NEEDS)[number];

/** Every hold code: the item codes, then the holds a card entry can carry. */
export const MARKETING_NEEDS = [
  ...ITEM_NEEDS,
  "no_mandate",
  "reply",
  "new_channel",
  "not_connected",
  "by_hand",
] as const;
export type MarketingNeed = (typeof MARKETING_NEEDS)[number];

/**
 * A hold code on the wire. Output schemas take any code of this shape, not
 * just today's list, so a newer server's code never fails an older reader;
 * `marketingNeedLabel` shows nothing for a code it doesn't know.
 */
export const MarketingNeedCodeSchema = z.string().regex(/^[a-z_]{1,32}$/);

const NEED_LABELS: ReadonlyMap<string, string> = new Map<MarketingNeed, string>([
  ["first_post", "First post"],
  ["sensitive", "Sensitive"],
  ["check", "Check this"],
  ["budget", "Over the fee limit"],
  ["paused", "Autopilot paused"],
  ["missed", "Missed its time"],
  ["stopped", "You stopped it"],
  ["reply", "Reply"],
  ["new_channel", "New channel"],
  ["not_connected", "Not connected"],
]);

/** The chip for a hold code; null (no chip) for no_mandate, by_hand and any code it doesn't know. */
export function marketingNeedLabel(code: string): string | null {
  return NEED_LABELS.get(code) ?? null;
}
