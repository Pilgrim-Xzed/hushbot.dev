/*
 * View types shared across component batches, so no leaf imports another
 * component file for a type.
 */

/** What the stage shows for the selected bot; "feed" is the CMO's work ledger. */
export type StageView = "chat" | "schedule" | "skills" | "feed";

/** How many schedules the bot has and how many skills it uses; null while unknown. */
export type ViewCounts = {
  schedules: number | null;
  skills: number | null;
};

/** The brief a chosen row opens onto. */
export type ChoiceBriefContent = { bestFor: string; pros: string[]; cons: string[] };
