import type { Me } from "@hush/contracts";

/** A signed-in account with a team on an active plan: nothing is gated. Fake ids only. */
export const ENTITLED_ME: Me = {
  userId: "test-user",
  createdAt: "2026-01-01T00:00:00.000Z",
  backupConfirmed: true,
  team: { id: "test-team", name: "Quiet Harbor", createdAt: "2026-01-01T00:00:00.000Z" },
  subscription: {
    planId: "classified",
    term: "month",
    status: "active",
    currentPeriodEnd: "2099-01-01T00:00:00.000Z",
  },
};

/** The props every Home render needs beyond what a test is about. */
export const HOME_PROPS = {
  me: ENTITLED_ME,
  onPlans: () => {},
  onRefreshMe: () => {},
};

/** An in-memory BroadcastChannel: messages reach every other channel of the same name. */
export class FakeChannel {
  static open: FakeChannel[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(readonly name: string) {
    FakeChannel.open.push(this);
  }
  postMessage(data: unknown) {
    for (const channel of FakeChannel.open) {
      if (channel !== this && channel.name === this.name) {
        channel.onmessage?.(new MessageEvent("message", { data }));
      }
    }
  }
  close() {
    FakeChannel.open = FakeChannel.open.filter((channel) => channel !== this);
  }
}
