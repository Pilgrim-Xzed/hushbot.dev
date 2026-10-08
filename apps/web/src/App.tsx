import type { Me, PlanId, PlanTerm } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AuthEntrance } from "./AuthEntrance";
import {
  armSignedOut,
  broadcastAuthChange,
  disarmSignedOut,
  onAuthChange,
  onSignedOut,
} from "./lib/auth-events";
import { rpc } from "./lib/rpc";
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
  const [inviteToken, setInviteToken] = useState(() => parseTeamInvite(window.location.hash));
  const inviteRef = useRef(inviteToken);
  inviteRef.current = inviteToken;
  const [view, setView] = useState<View>({ name: "loading" });
  const [me, setMe] = useState<Me | null>(null);
  const meRef = useRef(me);
  meRef.current = me;
  const viewName = useRef(view.name);
  viewName.current = view.name;
  // Every auth/navigation change invalidates older preparation responses.
  const routeRequest = useRef(0);
  useEffect(() => {
    const capture = () => {
      const hash = window.location.hash;
      if (!new URLSearchParams(hash.slice(1)).has("invite")) return;
      const token = parseTeamInvite(hash);
      clearTeamInvite();
      if (!token) return;
      inviteRef.current = token;
      setInviteToken(token);
      // Never interrupt the only display of a newly generated account number.
      if (meRef.current?.backupConfirmed && viewName.current !== "reveal") {
        routeRequest.current += 1;
        setView({ name: "invite" });
      }
    };
    capture();
    window.addEventListener("hashchange", capture);
    return () => window.removeEventListener("hashchange", capture);
  }, []);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const prepareWorkspace = useCallback(async (account: Me, request: number) => {
    const current = () => mounted.current && routeRequest.current === request;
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
        meRef.current = prepared;
        setMe(prepared);
      }
      // The next screen asks explicitly before any subscription, bot or computer action.
      setView({ name: "quick-setup" });
    } catch (error) {
      if (!current()) return;
      if (isUnauthorized(error)) {
        setMe(null);
        setView({ name: "welcome", signedOut: true });
      } else {
        setView({ name: "preparing", failed: true });
      }
    }
  }, []);

  /** Ask who we are and route there; never throws. */
  const boot = useCallback(
    async (continueSetup = false) => {
      const request = ++routeRequest.current;
      try {
        const next = await rpc.auth.me();
        if (!mounted.current || routeRequest.current !== request) return;
        armSignedOut();
        meRef.current = next;
        setMe(next);
        if (next.backupConfirmed && inviteRef.current) setView({ name: "invite" });
        else if (next.backupConfirmed && (!next.team || continueSetup))
          await prepareWorkspace(next, request);
        else if (next.backupConfirmed) {
          // A hosted checkout/reload resumes setup until a real bot exists.
          const { bots } = await rpc.bots.list();
          if (!mounted.current || routeRequest.current !== request) return;
          setView(
            bots.some((bot) => !bot.parentBotId) ? { name: "home" } : { name: "quick-setup" },
          );
        } else setView(routeFor(next));
      } catch (error) {
        if (!mounted.current || routeRequest.current !== request) return;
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
      }
    },
    [prepareWorkspace],
  );

  const refreshMe = useCallback(() => {
    rpc.auth.me().then(
      (next) => {
        if (mounted.current) setMe(next);
      },
      () => {
        // A refused session signs out through the event; anything else keeps the last answer.
      },
    );
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(
    () =>
      onSignedOut(() => {
        routeRequest.current += 1;
        setView((current) =>
          SIGNED_IN_VIEWS.has(current.name) || current.name === "loading"
            ? { name: "welcome", signedOut: true }
            : current,
        );
        setMe(null);
      }),
    [],
  );

  // Another tab signed in or out. Reveal holds the only copy of a new number,
  // so it is never interrupted.
  useEffect(
    () =>
      onAuthChange(() => {
        if (viewName.current !== "reveal") void boot();
      }),
    [boot],
  );

  const signOut = async () => {
    routeRequest.current += 1;
    disarmSignedOut();
    try {
      await rpc.auth.logout();
    } catch {
      // The session may already be gone; returning to Welcome is enough.
    }
    broadcastAuthChange();
    setMe(null);
    setView({ name: "welcome" });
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
    setMe((current) => (current ? { ...current, subscription } : current));
    setView(from === "onboarding" ? { name: "home", createBot: true } : { name: "home" });
  };

  if (view.name === "loading" || (view.name === "preparing" && !view.failed)) {
    return (
      <div className="setup-loading">
        <SetupChrome />
        <div className="setup-loading-body" role="status">
          <img src="/assets/hush.png" alt="" width="64" height="64" />
          <span>{view.name === "preparing" ? "Preparing your workspace…" : "Opening Hush…"}</span>
        </div>
      </div>
    );
  }
  if (view.name === "quick-setup" && me) {
    const request = routeRequest.current;
    const current = () =>
      mounted.current &&
      routeRequest.current === request &&
      viewName.current === "quick-setup" &&
      meRef.current?.userId === me.userId;
    return (
      <QuickSetup
        key={me.userId}
        me={me}
        onComplete={(bot) => {
          if (current())
            setView({ name: "home", botId: bot.id, computerOpen: !bot.isWorkspaceAssistant });
        }}
        onSubscriptionChange={(subscription) => {
          if (current()) setMe((account) => (account ? { ...account, subscription } : account));
        }}
      />
    );
  }
  const finishInvite = async (joined: boolean) => {
    if (!me) return;
    const request = ++routeRequest.current;
    inviteRef.current = null;
    const next = routeFor(me);
    if (next.name === "preparing") {
      setInviteToken(null);
      await prepareWorkspace(me, request);
    } else if (next.name === "home") {
      try {
        const { bots } = await rpc.bots.list();
        if (!mounted.current || routeRequest.current !== request) return;
        setInviteToken(null);
        setView(
          !bots.some((bot) => !bot.parentBotId)
            ? { name: "quick-setup" }
            : { name: "home", area: joined ? "team" : undefined },
        );
      } catch (error) {
        if (!mounted.current || routeRequest.current !== request) return;
        setInviteToken(null);
        setView(isUnauthorized(error) ? { name: "welcome", signedOut: true } : { name: "offline" });
      }
    } else {
      setInviteToken(null);
      setView(next);
    }
  };
  const invitation =
    view.name === "invite" && inviteToken && me ? (
      <AcceptInvite
        key={`${me.userId}:${inviteToken}`}
        token={inviteToken}
        onCancel={() => void finishInvite(false)}
        onJoined={() => void finishInvite(true)}
      />
    ) : null;
  if (invitation && !me?.team) return invitation;
  if (view.name === "pricing" || view.name === "home" || invitation) {
    const pricing =
      view.name === "pricing" ? (
        <Pricing
          from={view.from}
          subscription={me?.subscription ?? null}
          onSubscribe={(planId, term) => subscribe(view.from, planId, term)}
          onLeave={() => setView({ name: "home" })}
        />
      ) : null;
    if (view.name === "pricing" && view.from === "onboarding") return pricing;
    // Every route into Home carries the account it answered for.
    if (!me) return null;
    // Same-account overlays preserve drafts. An account switch must discard them.
    return (
      <>
        {pricing}
        {invitation}
        <div
          className="home-host"
          hidden={pricing !== null || invitation !== null}
          inert={pricing !== null || invitation !== null}
        >
          <Home
            key={me.userId}
            active={pricing === null && invitation === null}
            me={me}
            initialCreating={view.name === "home" && view.createBot}
            initialArea={view.name === "home" ? view.area : undefined}
            initialBotId={view.name === "home" ? view.botId : undefined}
            initialComputerOpen={view.name === "home" && view.computerOpen}
            onPlans={() => setView({ name: "pricing", from: "home" })}
            onRefreshMe={refreshMe}
            onSignOut={() => void signOut()}
          />
        </div>
      </>
    );
  }

  /** Creates the account and reveals its number; FORBIDDEN means an access code is required. */
  const onboard = async (accessCode?: string): Promise<AccessOutcome> => {
    try {
      const { accountNumber } = await (accessCode === undefined
        ? rpc.auth.onboard()
        : rpc.auth.onboard({ accessCode }));
      // Onboarding already signed this tab in. A route another tab's change
      // started meanwhile must not replace the only display of the number.
      routeRequest.current += 1;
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

  return (
    <AuthEntrance
      variant={view.name === "reveal" || view.name === "resume" ? "setup" : "entry"}
      stage={
        view.name === "preparing"
          ? "workspace"
          : view.name === "login" || view.name === "offline" || view.name === "access"
            ? undefined
            : "account"
      }
    >
      {inviteToken ? (
        <p className="entrance-invite-notice" role="status">
          You have a team invitation. Create an account or sign in to join.
        </p>
      ) : null}
      {view.name === "welcome" ? (
        <Welcome
          signedOut={view.signedOut}
          onNewAccount={createAccount}
          onHaveNumber={() => setView({ name: "login" })}
        />
      ) : view.name === "offline" ? (
        <Offline onRetry={() => boot(view.continueSetup)} />
      ) : view.name === "access" ? (
        <AccessCode onBack={() => setView({ name: "welcome" })} onSubmit={onboard} />
      ) : view.name === "reveal" ? (
        <Reveal
          accountNumber={view.accountNumber}
          failed={view.failed}
          onRetry={createAccount}
          onContinue={async () => {
            if (!view.accountNumber) return;
            await rpc.auth.confirmBackup();
            // The number leaves App state here: routing replaces the reveal view.
            await boot(true);
          }}
        />
      ) : view.name === "resume" ? (
        <Resume onUnlock={unlock} onStartOver={signOut} />
      ) : view.name === "preparing" ? (
        <div className="entrance-actions">
          <div className="entrance-heading">
            <h1>Let’s try that again.</h1>
            <p role="alert">Couldn’t prepare your workspace.</p>
          </div>
          <button
            type="button"
            className="btn entrance-button"
            onClick={() => {
              if (me) void prepareWorkspace(me, ++routeRequest.current);
            }}
          >
            Try again
          </button>
        </div>
      ) : (
        <Login onBack={() => setView({ name: "welcome" })} onUnlock={unlock} />
      )}
    </AuthEntrance>
  );
}
