import type { AgentCard, AgentCardsStatus } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { rpc } from "./rpc";

/** One account-scoped snapshot shared by the sidebar and card manager. */
export function useWorkspaceCards(ownerId: string) {
  const [status, setStatus] = useState<AgentCardsStatus | null>(null);
  const [cards, setCards] = useState<AgentCard[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [preparing, setPreparing] = useState(false);
  const [setupPending, setSetupPending] = useState<"verification" | "payment" | null>(null);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const sandboxPrepared = useRef(false);
  const refresh = useCallback(async (afterSetup = false) => {
    const request = ++generation.current;
    setLoading(true);
    setError("");
    setSetupPending(null);
    try {
      let next = afterSetup ? await rpc.agentCards.refreshSetup() : await rpc.agentCards.status();
      if (request !== generation.current) return null;
      setStatus(next);
      if (next.available && next.mode === "sandbox" && !sandboxPrepared.current) {
        setPreparing(true);
        try {
          await rpc.agentCards.ensureSandbox();
          if (request !== generation.current) return null;
          sandboxPrepared.current = true;
          next = { ...next, connected: true };
          setStatus(next);
        } catch (error) {
          if (request !== generation.current) return null;
          const waiting =
            error instanceof ORPCError
              ? error.code === "SANDBOX_VERIFICATION_PENDING"
                ? "verification"
                : error.code === "SANDBOX_PAYMENT_PENDING"
                  ? "payment"
                  : null
              : null;
          setSetupPending(waiting);
          setError(
            waiting === "verification"
              ? "Agentcard hasn’t approved sandbox verification yet. No card has been issued."
              : waiting === "payment"
                ? "Agentcard hasn’t completed sandbox payment setup yet. No card has been issued."
                : "Couldn’t prepare the test card. Try again.",
          );
          // Default-card provisioning must not hide existing cards in a connected account.
        }
        setPreparing(false);
      }
      const result = next.available && next.connected ? await rpc.agentCards.list() : { cards: [] };
      if (request !== generation.current) return null;
      setCards(result.cards);
      return next;
    } catch {
      if (request === generation.current) {
        setError("Couldn’t load cards. Try again.");
      }
      return null;
    } finally {
      if (request === generation.current) {
        setLoading(false);
        setPreparing(false);
      }
    }
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: account changes must discard the previous account's snapshot.
  useEffect(() => {
    setStatus(null);
    setCards(null);
    sandboxPrepared.current = false;
    void refresh();
    return () => {
      generation.current += 1;
    };
  }, [ownerId, refresh]);
  return { ownerId, status, cards, loading, preparing, setupPending, error, refresh, setCards };
}

export type WorkspaceCards = ReturnType<typeof useWorkspaceCards>;
