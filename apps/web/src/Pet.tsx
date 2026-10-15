import type { Bot, ChatPreview, Plan, SystemStatus } from "@hush/contracts";
import { MESSAGE_TEXT_MAX_LENGTH } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { onAuthChange } from "./lib/auth-events";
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
  PET_POLL_ACTIVE_MS,
  PET_POLL_MS,
} from "./lib/pet";
import type { LatestSeqs, PetMoment } from "./lib/pet-expression";
import {
  hasNewReply,
  initialMoments,
  latestSeqs,
  nextExpressionChange,
  PREVIEW_ERROR_STREAK,
  petExpression,
  petMoments,
} from "./lib/pet-expression";
import { unansweredQuestion } from "./lib/question";
import { rpc } from "./lib/rpc";
import { createEventListener, createMediaQuery } from "./lib/solid";
import { activePlan, subscriptionRefusal } from "./lib/subscription";
import { PetMascot } from "./PetMascot";

declare global {
  interface Window {
    /** The desktop pet window's bridge (its preload); absent in a plain browser. */
    hushPet?: {
      resize: (width: number, height: number) => void;
      open: (intent: DeepLink) => void;
      /** Initializes the signed-in account's browser route without exposing credentials. */
      prepareConnection?: () => Promise<void>;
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

/**
 * The desktop pet: the hush mascot over a pill that messages, calls, or opens
 * the most recent bot. Signed out, it is the mascot alone.
 */
export function Pet() {
  const [signedIn, setSignedIn] = createSignal(false);
  const [bots, setBots] = createSignal<readonly Bot[]>([]);
  const [previews, setPreviews] = createSignal<readonly ChatPreview[]>([]);
  const [system, setSystem] = createSignal<SystemStatus | null>(null);
  const [plan, setPlan] = createSignal<Plan | null>(null);
  const [planState, setPlanState] = createSignal<"loading" | "ready" | "error">("loading");
  const [seen, setSeen] = createSignal<Record<string, number>>(loadSeen());
  // The owner's own messages sent while replies were still unread: a seen mark
  // cannot skip them, so the bell leaves them out by seq.
  const [own, setOwn] = createSignal<OwnSeqs>({});
  // The bot the open input writes to; fixed while it is open, so a reply
  // elsewhere never redirects a half-typed message.
  const [composeFor, setComposeFor] = createSignal<string | null>(null);
  // Drafts stay in memory only, kept for their bot while the input is closed.
  const [draft, setDraft] = createSignal<{ botId: string; text: string } | null>(null);
  const [sending, setSending] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  // The last send was refused because the team's plan does not cover it.
  const [refused, setRefused] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  const [hovering, setHovering] = createSignal(false);
  // The expression's clock and windows; every change carries its own time.
  const [moments, setMoments] = createSignal(initialMoments(Date.now()));
  const moment = (next: PetMoment) => setMoments((current) => petMoments(current, next));
  const reducedMotion = createMediaQuery("(prefers-reduced-motion: reduce)");
  let root!: HTMLDivElement;
  let pencil: HTMLButtonElement | undefined;
  let input: HTMLInputElement | undefined;
  let compose: HTMLDivElement | undefined;
  let planNote: HTMLParagraphElement | undefined;
  let refresh: () => void = () => {};
  let inFlight = false;
  let authGeneration = 0;
  let imeActive = false;
  let focusPencil = false;
  // The last failed submission: retrying the same text reuses its idempotency key.
  let attempt: { botId: string; text: string; nonce: string } | null = null;

  onMount(() => {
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
      authGeneration += 1;
      session += 1;
      botIds = null;
      listing = false;
      statusKnown = false;
      asking = false;
      checkingPlan = false;
      latest = null;
      attempt = null;
      batch(() => {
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
      });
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
          batch(() => {
            setPlan(activePlan(me));
            setPlanState("ready");
            setRefused(false);
          });
        },
        (error: unknown) => {
          if (cancelled || mine !== session) return;
          checkingPlan = false;
          batch(() => {
            setPlan(null);
            setPlanState("error");
          });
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
          batch(() => {
            if (hasNewReply(latest, list)) moment({ kind: "reply", at: Date.now() });
            else if (anyWorking(list)) moment({ kind: "touch", at: Date.now() });
            latest = latestSeqs(list);
            setSignedIn(true);
            setPreviews(list);
            setSeen(loadSeen());
          });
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
    refresh = tick;
    tick();
    // The main window signed in or out: ask now instead of at the next tick.
    const stopListening = onAuthChange(() => {
      authGeneration += 1;
      tick();
    });
    onCleanup(() => {
      cancelled = true;
      authGeneration += 1;
      stopListening();
      if (timer !== undefined) window.clearTimeout(timer);
      refresh = () => {};
    });
  });

  // The main window marks chats read; its writes land here as storage events.
  createEventListener(window, "storage", (event) => {
    if (event.key === SEEN_STORAGE_KEY || event.key === null) setSeen(loadSeen());
  });

  // The window takes the content's size; the root is intrinsic-sized, so the
  // resize never feeds back into its layout.
  onMount(() => {
    const element = root;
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
    onCleanup(() => observer.disconnect());
  });

  // Any pointer or key on the pet is activity; a pointer over it has its attention.
  onMount(() => {
    const touch = () => moment({ kind: "touch", at: Date.now() });
    const enter = () => {
      touch();
      setHovering(true);
    };
    const leave = () => {
      touch();
      setHovering(false);
    };
    createEventListener(root, "pointerenter", enter);
    createEventListener(root, "pointerleave", leave);
    createEventListener(root, "pointerdown", touch);
    createEventListener(root, "keydown", touch);
  });

  // Timed expressions end, and sleep comes, without anything else changing.
  createEffect(() => {
    const current = moments();
    const next = nextExpressionChange(current);
    if (next === undefined) return;
    const timer = window.setTimeout(
      () => moment({ kind: "tick", at: Math.max(Date.now(), next) }),
      next - current.now,
    );
    onCleanup(() => window.clearTimeout(timer));
  });

  const targetId = createMemo(() => (signedIn() ? mostRecentBotId(bots(), previews()) : undefined));
  const target = createMemo(() => bots().find((bot) => bot.id === targetId()));
  const composeBot = createMemo(() => {
    const id = composeFor();
    return id === null ? undefined : bots().find((bot) => bot.id === id);
  });
  const composePreview = createMemo(() =>
    previews().find((preview) => preview.botId === composeBot()?.id),
  );
  const working = createMemo(() => signedIn() && anyWorking(previews()));
  const count = createMemo(() => (signedIn() ? bellCount(previews(), seen(), own()) : 0));
  const draftText = createMemo(() => {
    const bot = composeBot();
    const current = draft();
    return bot && current?.botId === bot.id ? current.text : "";
  });
  const text = createMemo(() => draftText().trim());
  const locked = createMemo(() => {
    const bot = composeBot();
    return refused() || !bot || plan() === null;
  });
  const canSend = createMemo(() => {
    const bot = composeBot();
    return (
      bot !== undefined &&
      !locked() &&
      (system()?.modelConnected ?? false) &&
      !sending() &&
      !isWorking(composePreview()) &&
      text().length > 0 &&
      text().length <= MESSAGE_TEXT_MAX_LENGTH
    );
  });
  const expression = createMemo(() => {
    const current = moments();
    return petExpression(
      {
        signedIn: signedIn(),
        dragging: dragging(),
        oopsUntil: current.oopsUntil,
        // The alert face is for a computer handoff; a question waits on the bell.
        needsYou: signedIn() && previews().some((preview) => preview.control.request !== null),
        happyUntil: current.happyUntil,
        sending: sending(),
        working: working(),
        hovering: hovering(),
        inputOpen: composeBot() !== undefined,
        lastActivityAt: current.lastActivityAt,
      },
      current.now,
    );
  });
  const note = (): string => {
    if (refused() || planState() === "ready") {
      return "Subscribe to send messages.";
    }
    return planState() === "error"
      ? "Couldn’t check your subscription."
      : "Checking your subscription…";
  };

  createEffect(
    on(composeFor, (current) => {
      const returnFocus = focusPencil;
      focusPencil = false;
      if (current !== null) input?.focus();
      else if (returnFocus) pencil?.focus();
    }),
  );

  /** Esc and a send hand focus back to the pencil; leaving the input does not. */
  const collapse = (returnFocus: boolean) => {
    if (returnFocus) focusPencil = true;
    setComposeFor(null);
  };

  // Focus leaving the input and its send button folds them away; the draft waits for the pencil.
  const leave = (event: FocusEvent) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || (!compose?.contains(next) && !planNote?.contains(next)))
      collapse(false);
  };

  const send = async () => {
    const bot = composeBot();
    if (!bot || !canSend() || inFlight) return;
    const botId = bot.id;
    const sent = text();
    const previousSeq = composePreview()?.message?.seq ?? 0;
    // Sends wait for any reply under way, so words to the bot's open question
    // answer it in the owner's own words, as the chat's composer does.
    const open = unansweredQuestion(composePreview()?.message);
    const retry = attempt;
    const nonce =
      retry && retry.botId === botId && retry.text === sent ? retry.nonce : crypto.randomUUID();
    attempt = { botId, text: sent, nonce };
    inFlight = true;
    batch(() => {
      moment({ kind: "touch", at: Date.now() });
      setSending(true);
      setFailed(false);
      setRefused(false);
    });
    let ok = false;
    const generation = authGeneration;
    try {
      const bridge = window.hushPet;
      if (bridge?.prepareConnection) {
        await bridge.prepareConnection();
      } else if (bridge && system()?.computers.egress) {
        // Old pet shells cannot prepare the route. Keep the draft and hand
        // off to the main window instead of starting through cloud egress.
        openMain({ botId, view: "chat" });
        throw new Error("Open Hush to prepare the connection.");
      }
      if (generation !== authGeneration || !signedIn()) throw new Error("The account changed.");
      await rpc.chat.send({
        botId,
        text: sent,
        clientNonce: nonce,
        ...(open ? { answering: { blockId: open.id, selected: [] } } : {}),
        questions: true,
      });
      ok = true;
    } catch (error) {
      // The draft stays for another try; a plan refusal says why.
      if (subscriptionRefusal(error)) setRefused(true);
    } finally {
      inFlight = false;
      setSending(false);
    }
    if (!ok) {
      batch(() => {
        setFailed(true);
        moment({ kind: "fumble", at: Date.now() });
      });
      return;
    }
    attempt = null;
    // Your own message is never news. Sends wait for the last reply, so it
    // took the next seq; replies still waiting keep their mark and the bell
    // skips this seq instead.
    const ownSeq = previousSeq + 1;
    const mark = loadSeen()[botId];
    batch(() => {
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
    });
    refresh();
  };

  return (
    <div ref={root} class="pet">
      <PetMascot
        label="Hush"
        expression={expression()}
        reducedMotion={reducedMotion()}
        cue={`${moments().cheeredAt ?? 0}:${moments().oopsUntil ?? 0}`}
        onDragChange={setDragging}
        onBoop={() => moment({ kind: "boop", at: Date.now() })}
      />
      <Show when={locked() && composeBot()}>
        {(bot) => (
          <p ref={planNote} class="pet-note" role="alert">
            {note()}
            <button
              type="button"
              class="text-btn"
              onBlur={leave}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => openMain({ view: "chat", botId: bot().id })}
            >
              Open Hush
            </button>
          </p>
        )}
      </Show>
      <Switch>
        <Match when={composeBot()}>
          {(bot) => (
            <div ref={compose} class="pet-compose" data-failed={failed() || undefined}>
              <input
                ref={input}
                class="pet-compose-input"
                aria-label={`Message ${bot().name}`}
                aria-invalid={failed() || undefined}
                placeholder={`Message ${bot().name}…`}
                maxlength={MESSAGE_TEXT_MAX_LENGTH}
                spellcheck={false}
                value={draftText()}
                readonly={sending()}
                onBlur={leave}
                onCompositionStart={() => {
                  imeActive = true;
                }}
                onCompositionEnd={() => {
                  imeActive = false;
                }}
                onInput={(event) => {
                  batch(() => {
                    setFailed(false);
                    setDraft({ botId: bot().id, text: event.currentTarget.value });
                  });
                }}
                onKeyDown={(event) => {
                  if (imeActive || event.isComposing || event.keyCode === 229) {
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
                class="pet-send"
                aria-label="Send message"
                disabled={!canSend()}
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
          )}
        </Match>
        <Match when={target()}>
          {(bot) => (
            <div class="pet-bar">
              <button
                ref={pencil}
                type="button"
                class="pet-btn"
                aria-label={`Message ${bot().name}`}
                onClick={() => {
                  batch(() => {
                    setFailed(false);
                    setComposeFor(bot().id);
                  });
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="m15 5 4 4M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19Z" />
                </svg>
              </button>
              <button
                type="button"
                class="pet-btn"
                aria-label={`Call ${bot().name}`}
                onClick={() => openMain({ view: "call", botId: bot().id })}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" />
                </svg>
              </button>
              <button
                type="button"
                class="pet-btn"
                aria-label={
                  count() > 0 ? `Notifications, ${formatUnread(count())}` : "Notifications"
                }
                onClick={() => {
                  const botId = bellTarget(previews(), seen(), own());
                  openMain(botId ? { view: "chat", botId } : { view: "chat" });
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0" />
                </svg>
                <Show when={count() > 0}>
                  <span class="pet-badge" aria-hidden="true">
                    {formatUnread(count())}
                  </span>
                </Show>
              </button>
            </div>
          )}
        </Match>
      </Switch>
    </div>
  );
}
