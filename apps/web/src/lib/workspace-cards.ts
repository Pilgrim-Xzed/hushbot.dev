import type { AgentCard, AgentCardsStatus } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { Accessor } from "solid-js";
import { createEffect, on, onCleanup, untrack } from "solid-js";
import { createStore } from "solid-js/store";
import { rpc } from "./rpc";

export type WorkspaceCardsState = {
  ownerId: string;
  status: AgentCardsStatus | null;
  cards: AgentCard[] | null;
  loading: boolean;
  preparing: boolean;
  setupPending: "verification" | "payment" | null;
  error: string;
};

/**
 * One account-scoped snapshot shared by the sidebar and card manager. A store:
 * read `model.cards` and the rest where they are used, never destructured, and
 * change it only through `refresh` and `setCards`.
 */
export type WorkspaceCards = WorkspaceCardsState & {
  refresh: (afterSetup?: boolean) => Promise<AgentCardsStatus | null>;
  setCards: (
    next: AgentCard[] | null | ((current: AgentCard[] | null) => AgentCard[] | null),
  ) => void;
};

export function createWorkspaceCards(ownerId: Accessor<string>): WorkspaceCards {
  let generation = 0;
  let sandboxPrepared = false;
  const [state, setState] = createStore<WorkspaceCards>({
    ownerId: untrack(ownerId),
    status: null,
    cards: null,
    loading: true,
    preparing: false,
    setupPending: null,
    error: "",
    refresh,
    setCards,
  });
  async function refresh(afterSetup = false): Promise<AgentCardsStatus | null> {
    const request = ++generation;
    setState({ loading: true, error: "", setupPending: null });
    try {
      let next = afterSetup ? await rpc.agentCards.refreshSetup() : await rpc.agentCards.status();
      if (request !== generation) return null;
      setState("status", next);
      if (next.available && next.mode === "sandbox" && !sandboxPrepared) {
        setState("preparing", true);
        try {
          await rpc.agentCards.ensureSandbox();
          if (request !== generation) return null;
          sandboxPrepared = true;
          next = { ...next, connected: true };
          setState("status", next);
        } catch (error) {
          if (request !== generation) return null;
          const waiting =
            error instanceof ORPCError
              ? error.code === "SANDBOX_VERIFICATION_PENDING"
                ? "verification"
                : error.code === "SANDBOX_PAYMENT_PENDING"
                  ? "payment"
                  : null
              : null;
          setState({
            setupPending: waiting,
            error:
              waiting === "verification"
                ? "Agentcard hasn’t approved sandbox verification yet. No card has been issued."
                : waiting === "payment"
                  ? "Agentcard hasn’t completed sandbox payment setup yet. No card has been issued."
                  : "Couldn’t prepare the test card. Try again.",
          });
          // Default-card provisioning must not hide existing cards in a connected account.
        }
        setState("preparing", false);
      }
      const result = next.available && next.connected ? await rpc.agentCards.list() : { cards: [] };
      if (request !== generation) return null;
      setState("cards", result.cards);
      return next;
    } catch {
      if (request === generation) {
        setState("error", "Couldn’t load cards. Try again.");
      }
      return null;
    } finally {
      if (request === generation) {
        setState({ loading: false, preparing: false });
      }
    }
  }
  function setCards(
    next: AgentCard[] | null | ((current: AgentCard[] | null) => AgentCard[] | null),
  ): void {
    setState("cards", typeof next === "function" ? next(untrack(() => state.cards)) : next);
  }
  // An account change discards the previous account's snapshot.
  createEffect(
    on(ownerId, (owner) => {
      setState({ ownerId: owner, status: null, cards: null });
      sandboxPrepared = false;
      void refresh();
      onCleanup(() => {
        generation += 1;
      });
    }),
  );
  return state;
}
