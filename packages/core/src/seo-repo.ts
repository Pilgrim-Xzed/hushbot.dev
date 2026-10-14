import type { SeoBinding, SeoChange } from "@hush/contracts";

export class SeoConflictError extends Error {
  constructor() {
    super("SEO work changed. Refresh and try again.");
    this.name = "SeoConflictError";
  }
}
export interface SeoBindingRecord {
  userId: string;
  data: SeoBinding;
}
export interface SeoChangeRecord {
  userId: string;
  data: SeoChange;
}
/** Writes compare versions; a reservation is persisted before external writes. */
export interface SeoRepo {
  binding(botId: string): Promise<SeoBindingRecord | null>;
  saveBinding(row: SeoBindingRecord, expectedVersion: number | null): Promise<void>;
  change(botId: string, id: string): Promise<SeoChangeRecord | null>;
  changes(botId: string, limit: number): Promise<SeoChangeRecord[]>;
  createChange(row: SeoChangeRecord): Promise<void>;
  updateChange(row: SeoChangeRecord, expectedVersion: number): Promise<void>;
  autopilotReservations(botId: string, since: Date): Promise<number>;
  pending(before: Date, limit: number): Promise<SeoChangeRecord[]>;
}
export function createMemorySeoRepo(): SeoRepo {
  const bindings = new Map<string, SeoBindingRecord>();
  const changes = new Map<string, SeoChangeRecord>();
  return {
    async binding(botId) {
      return structuredClone(bindings.get(botId) ?? null);
    },
    async saveBinding(row, expectedVersion) {
      const old = bindings.get(row.data.botId);
      if ((old?.data.version ?? null) !== expectedVersion || (old && old.userId !== row.userId))
        throw new SeoConflictError();
      bindings.set(row.data.botId, structuredClone(row));
    },
    async change(botId, id) {
      const row = changes.get(id);
      return row?.data.botId === botId ? structuredClone(row) : null;
    },
    async changes(botId, limit) {
      return structuredClone(
        [...changes.values()]
          .filter((row) => row.data.botId === botId)
          .sort((a, b) => b.data.createdAt.localeCompare(a.data.createdAt))
          .slice(0, limit),
      );
    },
    async createChange(row) {
      if (changes.has(row.data.id)) throw new SeoConflictError();
      changes.set(row.data.id, structuredClone(row));
    },
    async updateChange(row, expectedVersion) {
      const old = changes.get(row.data.id);
      if (
        !old ||
        old.userId !== row.userId ||
        old.data.botId !== row.data.botId ||
        old.data.version !== expectedVersion
      )
        throw new SeoConflictError();
      changes.set(row.data.id, structuredClone(row));
    },
    async autopilotReservations(botId, since) {
      return [...changes.values()].filter(
        ({ data }) =>
          data.botId === botId &&
          data.autopilotReservedAt !== null &&
          new Date(data.autopilotReservedAt) >= since,
      ).length;
    },
    async pending(before, limit) {
      return structuredClone(
        [...changes.values()]
          .filter(
            ({ data }) =>
              (["pr_open", "merged", "deployed"].includes(data.status) &&
                (!data.lastCheckedAt || new Date(data.lastCheckedAt) <= before)) ||
              (data.approval !== null &&
                data.pullRequest === null &&
                data.deliveryAttempts < 3 &&
                ["prepared", "blocked"].includes(data.status) &&
                (!data.nextAttemptAt || new Date(data.nextAttemptAt) <= before)),
          )
          .sort((a, b) =>
            (a.data.lastCheckedAt ?? a.data.createdAt).localeCompare(
              b.data.lastCheckedAt ?? b.data.createdAt,
            ),
          )
          .slice(0, limit),
      );
    },
  };
}
