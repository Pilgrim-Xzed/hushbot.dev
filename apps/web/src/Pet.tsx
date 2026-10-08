import type { Bot, ChatPreview, Plan, SystemStatus } from "@hush/contracts";
import { computerAllowed, MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import type { FocusEvent } from "react";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { onAuthChange } from "./lib/auth-events";
import { botModelConnected } from "./lib/bot-identity";
import { formatUnread, loadSeen, SEEN_STORAGE_KEY, saveSeen } from "./lib/chat-seen";
import type { DeepLink } from "./lib/deep-link";
import { formatDeepLink } from "./lib/deep-link";
import type { OwnSeqs } from "./lib/pet";
import {
  anyWorking,
  bellCount,
  bellTarget,
  isWorking,
  mostRecentBotId,
  needsYou,
  PET_POLL_ACTIVE_MS,
  PET_POLL_MS,
} from "./lib/pet";
import type { LatestSeqs } from "./lib/pet-expression";
import {
  hasNewReply,
  initialMoments,
  latestSeqs,
  nextExpressionChange,
  PREVIEW_ERROR_STREAK,
  petExpression,
  petMoments,
} from "./lib/pet-expression";
import { rpc } from "./lib/rpc";
import { activePlan, subscriptionRefusal } from "./lib/subscription";
import { PetMascot } from "./PetMascot";

declare global {
  interface Window {
    /** The desktop pet window's bridge (its preload); absent in a plain browser. */
    hushPet?: {
      resize: (width: number, height: number) => void;
      open: (intent: DeepLink) => void;
      /** Moves the window by a screen-pixel delta; main clamps it to the display. */
      dragBy?: (dx: number, dy: number) => void;
      /** A drag ended: main remembers the spot. */
      dragEnd?: () => void;
      /** Back to the default corner. */
      resetPosition?: () => void;
    };
  }
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof ORPCError && error.code === "UNAUTHORIZED";
}

/** The desktop app shows its main window; a plain browser opens the app in a new tab. */
function openMain(intent: DeepLink): void {
  if (window.hushPet) window.hushPet.open(intent);
  else window.open(`/${formatDeepLink(intent)}`, "_blank", "noopener");
}

function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(
    () => typeof matchMedia === "function" && matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia(query);
    const update = () => setReduced(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

/**
 * The desktop pet: the hush mascot over a pill that messages, calls, or opens
 * the most recent bot. Signed out, it is the mascot alone.
 */
export function Pet() {
  const [signedIn, setSignedIn] = useState(false);
  const [bots, setBots] = useState<readonly Bot[]>([]);
  const [previews, setPreviews] = useState<readonly ChatPreview[]>([]);
  const [system, setSystem] = useState<SystemStatus | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planState, setPlanState] = useState<"loading" | "ready" | "error">("loading");
  const [seen, setSeen] = useState<Record<string, number>>(() => loadSeen());
  // The owner's own messages sent while replies were still unread: a seen mark
  // cannot skip them, so the bell leaves them out by seq.
  const [own, setOwn] = useState<OwnSeqs>({});
  // The bot the open input writes to; fixed while it is open, so a reply
  // elsewhere never redirects a half-typed message.
  const [composeFor, setComposeFor] = useState<string | null>(null);
  // Drafts stay in memory only, kept for their bot while the input is closed.
  const [draft, setDraft] = useState<{ botId: string; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  // The last send was refused because the team's plan does not cover it.
  const [refused, setRefused] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [hovering, setHovering] = useState(false);
  // The expression's clock and windows; every change carries its own time.
  const [moments, moment] = useReducer(petMoments, undefined, () => initialMoments(Date.now()));
  const reducedMotion = useReducedMotion();
  const root = useRef<HTMLDivElement>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const compose = useRef<HTMLDivElement>(null);
  const planNote = useRef<HTMLParagraphElement>(null);
  const refresh = useRef<() => void>(() => {});
  const inFlight = useRef(false);
  const imeActive = useRef(false);
  const focusPencil = useRef(false);
  // The last failed submission: retrying the same text reuses its idempotency key.
  const attempt = useRef<{ botId: string; text: string; nonce: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let ticket = 0;
    let state: "unknown" | "in" | "out" = "unknown";
    // Per sign-in: bumping it orphans every answer still in flight.
    let session = 0;
    let botIds: ReadonlySet<string> | null = null;
    let listing = false;
    let statusKnown = false;
    let asking = false;
    let checkingPlan = false;
    // Replies are news only against an earlier poll in the same session.
    let latest: LatestSeqs | null = null;
    let failures = 0;

    const signOut = () => {
      failures = 0;
      if (state === "out") return;
      state = "out";
      session += 1;
      botIds = null;
      listing = false;
      statusKnown = false;
      asking = false;
      checkingPlan = false;
      latest = null;
      attempt.current = null;
      setSignedIn(false);
      setBots([]);
      setPreviews([]);
      setSystem(null);
      setPlan(null);
      setPlanState("loading");
      setOwn({});
      setComposeFor(null);
      setDraft(null);
      setFailed(false);
      setRefused(false);
    };
    const loadBots = () => {
      if (listing) return;
      listing = true;
      const mine = session;
      rpc.bots.list().then(
        ({ bots: list }) => {
          if (cancelled || mine !== session) return;
          listing = false;
          botIds = new Set(list.map((bot) => bot.id));
          setBots(list);
        },
        (error: unknown) => {
          if (cancelled || mine !== session) return;
          listing = false;
          if (isUnauthorized(error)) signOut();
        },
      );
    };
    const loadStatus = () => {
      if (statusKnown || asking) return;
      asking = true;
      const mine = session;
      rpc.system.status().then(
        (status) => {
          if (cancelled || mine !== session) return;
          asking = false;
          statusKnown = true;
          setSystem(status);
        },
        () => {
          // Sending stays off until a later tick hears back.
          if (!cancelled && mine === session) asking = false;
        },
      );
    };
    const loadPlan = () => {
      if (checkingPlan) return;
      checkingPlan = true;
      const mine = session;
      rpc.auth.me().then(
        (me) => {
          if (cancelled || mine !== session) return;
          checkingPlan = false;
          setPlan(activePlan(me));
          setPlanState("ready");
          setRefused(false);
        },
        (error: unknown) => {
          if (cancelled || mine !== session) return;
          checkingPlan = false;
          setPlan(null);
          setPlanState("error");
          if (isUnauthorized(error)) signOut();
        },
      );
    };
    const tick = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      ticket += 1;
      const mine = ticket;
      rpc.chat.previews().then(
        ({ previews: list }) => {
          if (cancelled || mine !== ticket) return;
          state = "in";
          failures = 0;
          if (hasNewReply(latest, list)) moment({ kind: "reply", at: Date.now() });
          else if (anyWorking(list)) moment({ kind: "touch", at: Date.now() });
          latest = latestSeqs(list);
          setSignedIn(true);
          setPreviews(list);
          setSeen(loadSeen());
          if (botIds === null || list.some((preview) => !botIds?.has(preview.botId))) loadBots();
          loadStatus();
          loadPlan();
          timer = window.setTimeout(tick, anyWorking(list) ? PET_POLL_ACTIVE_MS : PET_POLL_MS);
        },
        (error: unknown) => {
          if (cancelled || mine !== ticket) return;
          // Signed out shows the mascot alone; anything else keeps the last state.
          if (isUnauthorized(error)) signOut();
          else {
            failures += 1;
            if (failures === PREVIEW_ERROR_STREAK) moment({ kind: "fumble", at: Date.now() });
          }
          timer = window.setTimeout(tick, PET_POLL_MS);
        },
      );
    };
    refresh.current = tick;
    tick();
    // The main window signed in or out: ask now instead of at the next tick.
    const stopListening = onAuthChange(tick);
    return () => {
      cancelled = true;
      stopListening();
      if (timer !== undefined) window.clearTimeout(timer);
      refresh.current = () => {};
    };
  }, []);

  // The main window marks chats read; its writes land here as storage events.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === SEEN_STORAGE_KEY || event.key === null) setSeen(loadSeen());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // The window takes the content's size; the root is intrinsic-sized, so the
  // resize never feeds back into its layout.
  useLayoutEffect(() => {
    const element = root.current;
    const bridge = window.hushPet;
    if (!element || !bridge || typeof ResizeObserver === "undefined") return;
    let last = "";
    const observer = new ResizeObserver(() => {
      const { width, height } = element.getBoundingClientRect();
      const size = { width: Math.ceil(width), height: Math.ceil(height) };
      const key = `${size.width}x${size.height}`;
      if (key === last) return;
      last = key;
      bridge.resize(size.width, size.height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Any pointer or key on the pet is activity; a pointer over it has its attention.
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const touch = () => moment({ kind: "touch", at: Date.now() });
    const enter = () => {
      touch();
      setHovering(true);
    };
    const leave = () => {
      touch();
      setHovering(false);
    };
    element.addEventListener("pointerenter", enter);
    element.addEventListener("pointerleave", leave);
    element.addEventListener("pointerdown", touch);
    element.addEventListener("keydown", touch);
    return () => {
      element.removeEventListener("pointerenter", enter);
      element.removeEventListener("pointerleave", leave);
      element.removeEventListener("pointerdown", touch);
      element.removeEventListener("keydown", touch);
    };
  }, []);

  // Timed expressions end, and sleep comes, without anything else changing.
  useEffect(() => {
    const next = nextExpressionChange(moments);
    if (next === undefined) return;
    const timer = window.setTimeout(
      () => moment({ kind: "tick", at: Math.max(Date.now(), next) }),
      next - moments.now,
    );
    return () => window.clearTimeout(timer);
  }, [moments]);

  const targetId = signedIn ? mostRecentBotId(bots, previews) : undefined;
  const target = bots.find((bot) => bot.id === targetId);
  const composeBot = composeFor === null ? undefined : bots.find((bot) => bot.id === composeFor);
  const composePreview = previews.find((preview) => preview.botId === composeBot?.id);
  const working = signedIn && anyWorking(previews);
  const count = signedIn ? bellCount(previews, seen, own) : 0;
  const draftText = composeBot && draft?.botId === composeBot.id ? draft.text : "";
  const text = draftText.trim();
  const locked = refused || !composeBot || !computerAllowed(plan, composeBot.computerType);
  const canSend =
    composeBot !== undefined &&
    !locked &&
    botModelConnected(system, composeBot) &&
    !sending &&
    !isWorking(composePreview) &&
    text.length > 0 &&
    text.length <= MESSAGE_TEXT_MAX_LENGTH;
  const expression = petExpression(
    {
      signedIn,
      dragging,
      oopsUntil: moments.oopsUntil,
      needsYou: signedIn && previews.some(needsYou),
      happyUntil: moments.happyUntil,
      sending,
      working,
      hovering,
      inputOpen: composeBot !== undefined,
      lastActivityAt: moments.lastActivityAt,
    },
    moments.now,
  );

  useEffect(() => {
    const returnFocus = focusPencil.current;
    focusPencil.current = false;
    if (composeFor !== null) input.current?.focus();
    else if (returnFocus) pencil.current?.focus();
  }, [composeFor]);

  /** Esc and a send hand focus back to the pencil; leaving the input does not. */
  const collapse = (returnFocus: boolean) => {
    if (returnFocus) focusPencil.current = true;
    setComposeFor(null);
  };

  // Focus leaving the input and its send button folds them away; the draft waits for the pencil.
  const leave = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (
      !(next instanceof Node) ||
      (!compose.current?.contains(next) && !planNote.current?.contains(next))
    )
      collapse(false);
  };

  const send = async () => {
    if (!composeBot || !canSend || inFlight.current) return;
    const botId = composeBot.id;
    const sent = text;
    const previousSeq = composePreview?.message?.seq ?? 0;
    const retry = attempt.current;
    const nonce =
      retry && retry.botId === botId && retry.text === sent ? retry.nonce : crypto.randomUUID();
    attempt.current = { botId, text: sent, nonce };
    inFlight.current = true;
    moment({ kind: "touch", at: Date.now() });
    setSending(true);
    setFailed(false);
    setRefused(false);
    let ok = false;
    try {
      await rpc.chat.send({ botId, text: sent, clientNonce: nonce });
      ok = true;
    } catch (error) {
      // The draft stays for another try; a plan refusal says why.
      if (subscriptionRefusal(error)) setRefused(true);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
    if (!ok) {
      setFailed(true);
      moment({ kind: "fumble", at: Date.now() });
      return;
    }
    attempt.current = null;
    // Your own message is never news. Sends wait for the last reply, so it
    // took the next seq; replies still waiting keep their mark and the bell
    // skips this seq instead.
    const ownSeq = previousSeq + 1;
    const mark = loadSeen()[botId];
    if (mark === undefined || mark >= previousSeq) {
      setSeen(saveSeen({ [botId]: ownSeq }));
      setOwn(({ [botId]: _passed, ...rest }) => rest);
    } else {
      setOwn((current) => ({
        ...current,
        [botId]: [...(current[botId] ?? []).filter((seq) => seq > mark), ownSeq],
      }));
    }
    setDraft(null);
    collapse(true);
    refresh.current();
  };

  return (
    <div ref={root} className="pet">
      <PetMascot
        expression={expression}
        reducedMotion={reducedMotion}
        cue={`${moments.cheeredAt ?? 0}:${moments.oopsUntil ?? 0}`}
        onDragChange={setDragging}
        onBoop={() => moment({ kind: "boop", at: Date.now() })}
      />
      {composeBot && locked ? (
        <p ref={planNote} className="pet-note" role="alert">
          {refused || planState === "ready"
            ? plan && !computerAllowed(plan, composeBot.computerType)
              ? "Your plan doesn’t include this computer."
              : "Subscribe to send messages."
            : planState === "error"
              ? "Couldn’t check your subscription."
              : "Checking your subscription…"}
          <button
            type="button"
            className="text-btn"
            onBlur={leave}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => openMain({ view: "chat", botId: composeBot.id })}
          >
            Open Hush
          </button>
        </p>
      ) : null}
      {composeBot ? (
        <div ref={compose} className="pet-compose" data-failed={failed || undefined}>
          <input
            ref={input}
            className="pet-compose-input"
            aria-label={`Message ${composeBot.name}`}
            aria-invalid={failed || undefined}
            placeholder={`Message ${composeBot.name}…`}
            maxLength={MESSAGE_TEXT_MAX_LENGTH}
            spellCheck={false}
            value={draftText}
            readOnly={sending}
            onBlur={leave}
            onCompositionStart={() => {
              imeActive.current = true;
            }}
            onCompositionEnd={() => {
              imeActive.current = false;
            }}
            onChange={(event) => {
              setFailed(false);
              setDraft({ botId: composeBot.id, text: event.target.value });
            }}
            onKeyDown={(event) => {
              if (
                imeActive.current ||
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              ) {
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                collapse(true);
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (!event.repeat) void send();
              }
            }}
          />
          <button
            type="button"
            className="pet-send"
            aria-label="Send message"
            disabled={!canSend}
            onBlur={leave}
            // Keep focus in the input, so the click is not read as leaving it.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void send()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 19V5m-6 6 6-6 6 6" />
            </svg>
          </button>
        </div>
      ) : target ? (
        <div className="pet-bar">
          <button
            ref={pencil}
            type="button"
            className="pet-btn"
            aria-label={`Message ${target.name}`}
            onClick={() => {
              setFailed(false);
              setComposeFor(target.id);
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m15 5 4 4M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19Z" />
            </svg>
          </button>
          <button
            type="button"
            className="pet-btn"
            aria-label={`Call ${target.name}`}
            onClick={() => openMain({ view: "call", botId: target.id })}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" />
            </svg>
          </button>
          <button
            type="button"
            className="pet-btn"
            aria-label={count > 0 ? `Notifications, ${formatUnread(count)}` : "Notifications"}
            onClick={() => {
              const botId = bellTarget(previews, seen, own);
              openMain(botId ? { view: "chat", botId } : { view: "chat" });
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0" />
            </svg>
            {count > 0 ? (
              <span className="pet-badge" aria-hidden="true">
                {formatUnread(count)}
              </span>
            ) : null}
          </button>
        </div>
      ) : null}
    </div>
  );
}
