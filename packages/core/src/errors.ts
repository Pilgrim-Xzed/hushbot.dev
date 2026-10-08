import type { Limit } from "@hush/contracts";

/**
 * Thrown when a per-bot cap (sessions, schedules, spaces, pages per space) or the page
 * nesting depth would be exceeded. Carries only which limit, never content.
 */
export class LimitReachedError extends Error {
  constructor(readonly limit: Limit) {
    super("Limit reached");
    this.name = "LimitReachedError";
  }
}
