import type { Bot, Me, PlanId, PlanTerm } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { batch, createMemo, createSignal, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { AuthEntrance } from "./AuthEntrance";
import {
  armSignedOut,
  broadcastAuthChange,
  disarmSignedOut,
  onAuthChange,
  onSignedOut,
} from "./lib/auth-events";
import { createUpdater, isDesktop } from "./lib/desktop";
import { clearPendingSends } from "./lib/pending-sends";
import { rpc } from "./lib/rpc";
import { createEventListener, Keyed } from "./lib/solid";
import { clearTeamInvite, parseTeamInvite } from "./lib/team-invite";
import { SetupChrome } from "./SetupChrome";
import { AcceptInvite } from "./screens/AcceptInvite";
import type { AccessOutcome } from "./screens/AccessCode";
import { AccessCode } from "./screens/AccessCode";
import { Home } from "./screens/Home";
import type { UnlockOutcome } from "./screens/Login";
import { Login } from "./screens/Login";
import { Offline } from "./screens/Offline";
import { Pricing } from "./screens/Pricing";
import { QuickSetup } from "./screens/QuickSetup";
import { Resume } from "./screens/Resume";
import { Reveal } from "./screens/Reveal";
import { Welcome } from "./screens/Welcome";

// Solid assigns `inert` as a property, which jsdom does not reflect to the attribute; the
// `bool:` form writes the attribute itself, as browsers do for the property.
declare module "solid-js" {
  namespace JSX {
    interface ExplicitBoolAttributes {
      inert: boolean;
    }
  }
}

type View =
  | { name: "loading" }
  | { name: "offline"; continueSetup?: boolean }
  | { name: "welcome"; signedOut?: boolean }
  | { name: "reveal"; accountNumber?: string; failed?: boolean }
  | { name: "access" }
  | { name: "login" }
  | { name: "resume" }
  | { name: "preparing"; failed?: boolean }
  | { name: "quick-setup" }
  | { name: "invite" }
  | { name: "pricing"; from: "onboarding" | "home" }
  | {
      name: "home";
      createBot?: boolean;
      area?: "team";
      botId?: string;
      computerOpen?: boolean;
    };

type ViewNamed<N extends View["name"]> = Extract<View, { name: N }>;

/** Views that only make sense with a live session; a signed-out event leaves them. */
const SIGNED_IN_VIEWS: ReadonlySet<View["name"]> = new Set([
  "resume",
  "preparing",
  "quick-setup",
  "invite",
  "pricing",
  "home",
]);

/** Workspace preparation is automatic once the account number has been saved. */
function routeFor(me: Me): View {
  if (!me.backupConfirmed) return { name: "resume" };
  if (!me.team) return { name: "preparing" };
  return { name: "home" };
}

/**
 * Where a set-up account lands: its workspace once it has a bot, the first
 * bot's chat once it has a plan, and the plan choice before either.
 */
function firstRoute(me: Me, bots: readonly Bot[]): View {
  if (bots.some((bot) => !bot.parentBotId)) return { name: "home" };
  return me.subscription?.status === "active"
    ? { name: "home", createBot: true }
    : { name: "quick-setup" };
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof ORPCError && error.code === "UNAUTHORIZED";
}

/** Only a web page is ever opened from a checkout hand-off. */
function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

export function App() {
  // A fragment never reaches the server; remove it from the current history entry,
  // then retain the invitation only in memory while the account is unlocked.
  const [inviteToken, setInviteToken] = createSignal(parseTeamInvite(window.location.hash));
  const [view, setView] = createSignal<View>({ name: "loading" });
  const [me, setMe] = createSignal<Me | null>(null);
  // Every auth/navigation change invalidates older preparation responses.
  let routeRequest = 0;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  // The invitation being left: a boot that lands meanwhile must not reopen it.
  let leavingInvite: string | null = null;
  // The desktop updater reaches the Offline screen, so a broken build can still update itself.
  const updater = isDesktop() ? createUpdater() : null;

  /** The current view when it is `name`, for the screens that read its fields. */
  const viewAs = <N extends View["name"]>(name: N): ViewNamed<N> | null => {
    const current = view();
    return current.name === name ? (current as ViewNamed<N>) : null;
  };

  const capture = () => {
    const hash = window.location.hash;
    if (!new URLSearchParams(hash.slice(1)).has("invite")) return;
    const token = parseTeamInvite(hash);
    clearTeamInvite();
    if (!token) return;
    leavingInvite = null;
    // Paired writes land together, as React batched them: no branch sees a half state.
    batch(() => {
      setInviteToken(token);
      // Never interrupt the only display of a newly generated account number.
      if (me()?.backupConfirmed && view().name !== "reveal") {
        routeRequest += 1;
        setView({ name: "invite" });
      }
    });
  };
  createEventListener(window, "hashchange", capture);

  const prepareWorkspace = async (account: Me, request: number) => {
    const current = () => mounted && routeRequest === request;
    setView({ name: "preparing" });
    try {
      let prepared = account;
      if (!prepared.team) {
        try {
          const { team } = await rpc.teams.create({ name: "My workspace" });
          if (!current()) return;
          prepared = { ...prepared, team };
        } catch (error) {
          if (!current()) return;
          if (!(error instanceof ORPCError) || error.code !== "CONFLICT") throw error;
          // A successful response may have been lost, or another tab created the team.
          const refreshed = await rpc.auth.me();
          if (!current()) return;
          if (refreshed.userId !== account.userId || !refreshed.backupConfirmed || !refreshed.team)
            throw new Error("Workspace unavailable");
          prepared = refreshed;
        }
        setMe(prepared);
      }
      // The next screen asks explicitly before any subscription, bot or computer action.
      setView({ name: "quick-setup" });
    } catch (error) {
      if (!current()) return;
      if (isUnauthorized(error)) {
        batch(() => {
          setMe(null);
          setView({ name: "welcome", signedOut: true });
        });
      } else {
        setView({ name: "preparing", failed: true });
      }
    }
  };

  /** Ask who we are and route there; never throws. */
  const boot = async (continueSetup = false) => {
    const request = ++routeRequest;
    try {
      const next = await rpc.auth.me();
      if (!mounted || routeRequest !== request) return;
      armSignedOut();
      setMe(next);
      const invite = inviteToken();
      if (next.backupConfirmed && invite && invite !== leavingInvite) setView({ name: "invite" });
      else if (next.backupConfirmed && (!next.team || continueSetup))
        await prepareWorkspace(next, request);
      else if (next.backupConfirmed) {
        // A hosted checkout/reload resumes setup until a real bot exists; a
        // plan alone is past setup, and lands in the first bot's chat.
        const { bots } = await rpc.bots.list();
        if (!mounted || routeRequest !== request) return;
        setView(firstRoute(next, bots));
      } else setView(routeFor(next));
    } catch (error) {
      if (!mounted || routeRequest !== request) return;
      batch(() => {
        setMe(null);
        // A session that ended under a signed-in screen (e.g. signed out in
        // another tab) keeps saying so; the refusal may have announced it already.
        setView((current) =>
          !isUnauthorized(error)
            ? { name: "offline", continueSetup }
            : SIGNED_IN_VIEWS.has(current.name) || (current.name === "welcome" && current.signedOut)
              ? { name: "welcome", signedOut: true }
              : { name: "welcome" },
        );
      });
    }
  };

  const refreshMe = () => {
    rpc.auth.me().then(
      (next) => {
        if (mounted) setMe(next);
      },
      () => {
        // A refused session signs out through the event; anything else keeps the last answer.
      },
    );
  };

  onMount(() => {
    capture();
    void boot();
  });

  onCleanup(
    onSignedOut(() => {
      routeRequest += 1;
      batch(() => {
        setView((current) =>
          SIGNED_IN_VIEWS.has(current.name) || current.name === "loading"
            ? { name: "welcome", signedOut: true }
            : current,
        );
        setMe(null);
      });
    }),
  );

  // Another tab signed in or out. Reveal holds the only copy of a new number,
  // so it is never interrupted.
  onCleanup(
    onAuthChange(() => {
      if (view().name !== "reveal") void boot();
    }),
  );

  const signOut = async () => {
    routeRequest += 1;
    disarmSignedOut();
    try {
      await rpc.auth.logout();
    } catch {
      // The session may already be gone; returning to Welcome is enough.
    }
    broadcastAuthChange();
    batch(() => {
      setMe(null);
      setView({ name: "welcome" });
    });
    // Home has gone, and its cleanup stopped mirroring: the owner's unsent words leave with them.
    // An ended session keeps them for the same owner's re-login; another account never loads them.
    clearPendingSends();
  };

  const unlock = async (accountNumber: string): Promise<UnlockOutcome> => {
    try {
      await rpc.auth.login({ accountNumber });
    } catch (error) {
      // Only a refused number is "not recognized"; a limit or an outage says so.
      if (isUnauthorized(error)) return "unrecognized";
      if (error instanceof ORPCError && error.code === "TOO_MANY_REQUESTS") return "busy";
      return "offline";
    }
    broadcastAuthChange();
    await boot();
    return "unlocked";
  };

  const subscribe = async (from: "onboarding" | "home", planId: PlanId, term: PlanTerm) => {
    const { subscription, checkout } = await rpc.billing.subscribe({ planId, term });
    if (checkout.status === "redirect") {
      if (!isWebUrl(checkout.url)) throw new Error("Unexpected checkout");
      window.location.assign(checkout.url);
      return;
    }
    batch(() => {
      setMe((current) => (current ? { ...current, subscription } : current));
      setView(from === "onboarding" ? { name: "home", createBot: true } : { name: "home" });
    });
  };

  const finishInvite = async (joined: boolean) => {
    const account = me();
    if (!account) return;
    const request = ++routeRequest;
    leavingInvite = inviteToken();
    const next = routeFor(account);
    if (next.name === "preparing") {
      // One frame: the invite leaves and the spinner arrives together, so the
      // Switch never shows the entrance in between.
      batch(() => {
        setInviteToken(null);
        setView({ name: "preparing" });
      });
      await prepareWorkspace(account, request);
    } else if (next.name === "home") {
      try {
        const { bots } = await rpc.bots.list();
        if (!mounted || routeRequest !== request) return;
        batch(() => {
          setInviteToken(null);
          const route = firstRoute(account, bots);
          setView(route.name === "home" && joined ? { name: "home", area: "team" } : route);
        });
      } catch (error) {
        if (!mounted || routeRequest !== request) return;
        batch(() => {
          setInviteToken(null);
          setView(
            isUnauthorized(error) ? { name: "welcome", signedOut: true } : { name: "offline" },
          );
        });
      }
    } else {
      batch(() => {
        setInviteToken(null);
        setView(next);
      });
    }
  };

  /** Creates the account and reveals its number; FORBIDDEN means an access code is required. */
  const onboard = async (accessCode?: string): Promise<AccessOutcome> => {
    try {
      const { accountNumber } = await (accessCode === undefined
        ? rpc.auth.onboard()
        : rpc.auth.onboard({ accessCode }));
      // Onboarding already signed this tab in. A route another tab's change
      // started meanwhile must not replace the only display of the number.
      routeRequest += 1;
      armSignedOut();
      broadcastAuthChange();
      setView({ name: "reveal", accountNumber });
      return "created";
    } catch (error) {
      if (error instanceof ORPCError && error.code === "FORBIDDEN") return "refused";
      if (error instanceof ORPCError && error.code === "TOO_MANY_REQUESTS") return "busy";
      return "offline";
    }
  };

  const createAccount = async () => {
    setView({ name: "reveal" });
    const outcome = await onboard();
    if (outcome === "refused") setView({ name: "access" });
    else if (outcome !== "created") setView({ name: "reveal", failed: true });
  };

  const settingUp = () => {
    const current = view();
    return current.name === "loading" || (current.name === "preparing" && !current.failed);
  };
  const pricingFrom = () => viewAs("pricing")?.from ?? null;
  const homeView = () => viewAs("home");
  /** The invitation to accept, once the account is unlocked. */
  const invitation = createMemo(() => {
    const token = inviteToken();
    const account = me();
    if (view().name !== "invite" || token === null || account === null) return null;
    return { token, userId: account.userId, hasTeam: account.team !== null };
  });
  const overlay = () => pricingFrom() !== null || invitation() !== null;

  const acceptInvite = (current: () => { token: string; userId: string }) => (
    <Keyed by={() => `${current().userId}:${current().token}`}>
      {() => (
        <AcceptInvite
          token={current().token}
          onCancel={() => void finishInvite(false)}
          onJoined={() => void finishInvite(true)}
        />
      )}
    </Keyed>
  );

  return (
    <Switch
      fallback={
        <AuthEntrance
          variant={view().name === "reveal" || view().name === "resume" ? "setup" : "entry"}
          stage={
            view().name === "preparing"
              ? "workspace"
              : view().name === "login" || view().name === "offline" || view().name === "access"
                ? undefined
                : "account"
          }
        >
          <Show when={inviteToken()}>
            <p class="entrance-invite-notice" role="status">
              You have a team invitation. Create an account or sign in to join.
            </p>
          </Show>
          <Switch
            fallback={<Login onBack={() => setView({ name: "welcome" })} onUnlock={unlock} />}
          >
            <Match when={viewAs("welcome")}>
              {(current) => (
                <Welcome
                  signedOut={current().signedOut}
                  onNewAccount={createAccount}
                  onHaveNumber={() => setView({ name: "login" })}
                />
              )}
            </Match>
            <Match when={viewAs("offline")}>
              {(current) => (
                <Offline
                  onRetry={() => boot(current().continueSetup)}
                  update={updater?.state()}
                  onCheckForUpdates={updater ? () => void updater.check() : undefined}
                  onInstallUpdate={updater ? () => void updater.install() : undefined}
                />
              )}
            </Match>
            <Match when={view().name === "access"}>
              <AccessCode onBack={() => setView({ name: "welcome" })} onSubmit={onboard} />
            </Match>
            <Match when={viewAs("reveal")}>
              {(current) => (
                <Reveal
                  accountNumber={current().accountNumber}
                  failed={current().failed}
                  onRetry={createAccount}
                  onContinue={async () => {
                    if (!current().accountNumber) return;
                    await rpc.auth.confirmBackup();
                    // The number leaves App state here: routing replaces the reveal view.
                    await boot(true);
                  }}
                />
              )}
            </Match>
            <Match when={view().name === "resume"}>
              <Resume onUnlock={unlock} onStartOver={signOut} />
            </Match>
            <Match when={view().name === "preparing"}>
              <div class="entrance-actions">
                <div class="entrance-heading">
                  <h1>Let’s try that again.</h1>
                  <p role="alert">Couldn’t prepare your workspace.</p>
                </div>
                <button
                  type="button"
                  class="btn entrance-button"
                  onClick={() => {
                    const account = me();
                    if (account) void prepareWorkspace(account, ++routeRequest);
                  }}
                >
                  Try again
                </button>
              </div>
            </Match>
          </Switch>
        </AuthEntrance>
      }
    >
      <Match when={settingUp()}>
        <div class="setup-loading">
          <SetupChrome />
          <div class="setup-loading-body" role="status">
            <img src="/assets/hush.png" alt="" width="64" height="64" />
            <span>
              {view().name === "preparing" ? "Preparing your workspace…" : "Opening Hush…"}
            </span>
          </div>
        </div>
      </Match>
      <Match when={view().name === "quick-setup" ? me() : null}>
        {(account) => (
          <Keyed by={() => account().userId}>
            {(userId) => {
              // The generation as of the last route change, as a render re-read it.
              const request = createMemo(() => {
                view();
                me();
                inviteToken();
                return routeRequest;
              });
              const current = () =>
                mounted &&
                routeRequest === request() &&
                view().name === "quick-setup" &&
                me()?.userId === userId;
              return (
                <QuickSetup
                  me={account()}
                  onComplete={(bot) => {
                    if (current())
                      setView(
                        bot ? { name: "home", botId: bot.id } : { name: "home", createBot: true },
                      );
                  }}
                  onSubscriptionChange={(subscription) => {
                    if (current())
                      setMe((previous) => (previous ? { ...previous, subscription } : previous));
                  }}
                />
              );
            }}
          </Keyed>
        )}
      </Match>
      <Match when={invitation()?.hasTeam === false ? invitation() : null}>
        {(current) => acceptInvite(current)}
      </Match>
      <Match when={pricingFrom() === "onboarding"}>
        <Pricing
          from="onboarding"
          subscription={me()?.subscription ?? null}
          onSubscribe={(planId, term) => subscribe("onboarding", planId, term)}
          onLeave={() => setView({ name: "home" })}
        />
      </Match>
      <Match when={pricingFrom() !== null || homeView() !== null || invitation() !== null}>
        {/* Every route into Home carries the account it answered for. */}
        <Show when={me()}>
          {(account) => (
            <>
              <Show when={pricingFrom()}>
                {(from) => (
                  <Pricing
                    from={from()}
                    subscription={account().subscription}
                    onSubscribe={(planId, term) => subscribe(from(), planId, term)}
                    onLeave={() => setView({ name: "home" })}
                  />
                )}
              </Show>
              <Show when={invitation()}>{(current) => acceptInvite(current)}</Show>
              {/* Same-account overlays preserve drafts. An account switch must discard them. */}
              <div class="home-host" hidden={overlay()} bool:inert={overlay()}>
                <Keyed by={() => account().userId}>
                  {() => (
                    <Home
                      active={!overlay()}
                      me={account()}
                      initialCreating={homeView()?.createBot}
                      initialArea={homeView()?.area}
                      initialBotId={homeView()?.botId}
                      initialComputerOpen={homeView()?.computerOpen}
                      onPlans={() => setView({ name: "pricing", from: "home" })}
                      onRefreshMe={refreshMe}
                      onSignOut={() => void signOut()}
                    />
                  )}
                </Keyed>
              </div>
            </>
          )}
        </Show>
      </Match>
    </Switch>
  );
}
