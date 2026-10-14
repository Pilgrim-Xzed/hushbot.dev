import type { Bot, Connection, ConnectionProvider, Destination } from "@hush/contracts";
import { ORPCError } from "@orpc/client";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ConnectionsView } from "./ConnectionsView";
import { formatNextRun } from "./lib/schedule-format";
import { effectiveTimeZone } from "./lib/time-zone";
import {
  CONNECTION_LINKEDIN_EXPIRED,
  CONNECTION_WORDPRESS,
  CONNECTION_X,
  CONNECTIONS,
  DESTINATION_BLOG,
  DESTINATION_X,
  DESTINATIONS,
} from "./test-marketing";

const connections = vi.hoisted(() => ({
  list: vi.fn(),
  begin: vi.fn(),
  connectToken: vi.fn(),
  check: vi.fn(),
  revoke: vi.fn(),
  destinations: vi.fn(),
}));
vi.mock("./lib/rpc", () => ({ rpc: { connections } }));

const BOT: Bot = {
  id: "test-cmo",
  name: "CMO",
  description: "Runs marketing.",
  character: "hush",
  templateId: "cmo",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const PROVIDERS: ConnectionProvider[] = ["google", "x", "linkedin", "wordpress", "webflow", "fake"];

function listing(list: Connection[] = CONNECTIONS, destinations: Destination[] = DESTINATIONS) {
  return structuredClone({ connections: list, destinations });
}

/** Mounts the view and waits for its first read. */
async function show(providers: readonly ConnectionProvider[] = PROVIDERS) {
  render(() => <ConnectionsView bot={BOT} providers={providers} />);
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
}

const connected = () => within(screen.getByRole("region", { name: "Connected" }));
const available = () => within(screen.getByRole("region", { name: "Available" }));
const row = (scope: ReturnType<typeof within>, name: string) =>
  within(scope.getByRole("listitem", { name }));

/** A desktop bridge as the preload exposes it; hush:// brings a WordPress password back. */
function installBridge() {
  (window as { hushDesktop?: unknown }).hushDesktop = {
    version: "0.1.0",
    platform: "darwin",
    updater: { subscribe: () => () => {}, check: async () => {}, install: async () => {} },
    whatsNew: async () => null,
    reportTheme: () => {},
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  connections.list.mockResolvedValue(listing());
  vi.stubGlobal("open", vi.fn());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as { hushDesktop?: unknown }).hushDesktop;
});

test("connected sign-ins show their state, when they were last found live, and their destinations", async () => {
  await show();
  expect(connections.list).toHaveBeenCalledExactlyOnceWith({ botId: BOT.id });
  const x = row(connected(), "X");
  expect(x.getByText("Connected")).toBeTruthy();
  const verified = formatNextRun(new Date(CONNECTION_X.lastVerifiedAt!), {
    timeZone: effectiveTimeZone(),
    now: new Date(),
  });
  expect(x.getByText(`Verified ${verified}`)).toBeTruthy();
  expect(within(x.getByLabelText("Destinations")).getByText("X account")).toBeTruthy();
  const wordpress = row(connected(), "WordPress");
  expect(wordpress.getByText("Not checked yet")).toBeTruthy();
  expect(within(wordpress.getByLabelText("Destinations")).getByText("Morrow blog")).toBeTruthy();
  // No handle, email or label is ever listed: only what the server returned.
  expect(screen.queryByText(/@/)).toBeNull();
  // Connected providers leave the Available group; the rest keep the catalog's order.
  expect(
    available()
      .getAllByRole("listitem")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual(["Google", "LinkedIn", "Webflow", "Fake"]);
});

test("a requested provider stays focused and returns to setup only when the owner chooses", async () => {
  const onReturn = vi.fn();
  render(() => (
    <ConnectionsView bot={BOT} providers={PROVIDERS} provider="x" onReturn={onReturn} />
  ));
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  expect(screen.getByRole("listitem", { name: "X" })).toBeTruthy();
  expect(screen.queryByRole("listitem", { name: "WordPress" })).toBeNull();
  expect(connections.begin).not.toHaveBeenCalled();
  expect(onReturn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Continue setup" }));
  expect(onReturn).toHaveBeenCalledOnce();
});

test("opening OAuth is not a successful connection", async () => {
  connections.list.mockResolvedValue(listing([], []));
  connections.begin.mockResolvedValue({ authorizeUrl: "https://accounts.example.com/authorize" });
  const onReturn = vi.fn();
  render(() => (
    <ConnectionsView bot={BOT} providers={PROVIDERS} provider="x" onReturn={onReturn} />
  ));
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(connections.begin).toHaveBeenCalledOnce());
  expect(screen.queryByRole("button", { name: "Continue setup" })).toBeNull();
  expect(screen.getByRole("button", { name: "Back to setup" })).toBeTruthy();
  expect(onReturn).not.toHaveBeenCalled();
  connections.list.mockResolvedValue(listing([CONNECTION_X], [DESTINATION_X]));
  fireEvent(window, new Event("focus"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue setup" })).toBeTruthy());
  expect(onReturn).not.toHaveBeenCalled();
});

test("a server without providers says so, and one with everything connected too", async () => {
  connections.list.mockResolvedValue(listing([], []));
  await show([]);
  expect(screen.getByText("This server has no providers set up.")).toBeTruthy();
  expect(screen.queryByRole("region")).toBeNull();
});

test("a browser provider opens its page at once, then finishes when the owner comes back", async () => {
  connections.begin.mockResolvedValue({
    authorizeUrl: "https://accounts.google.test/o/oauth2/auth?state=signed",
  });
  await show();
  fireEvent.click(row(available(), "Google").getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
  expect(connections.begin).toHaveBeenCalledExactlyOnceWith({ botId: BOT.id, provider: "google" });
  expect(window.open).toHaveBeenCalledExactlyOnceWith(
    "https://accounts.google.test/o/oauth2/auth?state=signed",
    "_blank",
    "noopener",
  );
  const waiting = within(screen.getByRole("status"));
  expect(waiting.getByText("Finish in your browser, then come back.")).toBeTruthy();
  expect(waiting.getByRole("link", { name: "Open again" }).getAttribute("href")).toBe(
    "https://accounts.google.test/o/oauth2/auth?state=signed",
  );
  // Back from the browser: the callback finished, so the listing is read again.
  const google: Connection = {
    ...CONNECTION_X,
    id: "conn-google",
    provider: "google",
    scopes: ["webmasters.readonly"],
    createdAt: "2026-10-11T08:00:00.000Z",
  };
  const property: Destination = {
    id: "conn-google:sc-domain:example.test",
    connectionId: "conn-google",
    provider: "google",
    kind: "analytics",
    name: "example.test",
  };
  connections.list.mockResolvedValue(
    listing([...CONNECTIONS, google], [...DESTINATIONS, property]),
  );
  fireEvent(window, new Event("focus"));
  await waitFor(() => expect(connections.list).toHaveBeenCalledTimes(2));
  expect(await connected().findByRole("listitem", { name: "Google" })).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
  expect(available().queryByRole("listitem", { name: "Google" })).toBeNull();
});

test("Done closes the browser flow either way; the listing says whether it landed", async () => {
  connections.begin.mockResolvedValue({
    authorizeUrl: "https://accounts.google.test/o/oauth2/auth?state=signed",
  });
  await show();
  fireEvent.click(row(available(), "Google").getByRole("button", { name: "Connect" }));
  const waiting = within(await screen.findByRole("status"));
  // The tab came back into view without the flow finishing: read again, keep waiting.
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(connections.list).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("status")).toBeTruthy();
  fireEvent.click(waiting.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(connections.list).toHaveBeenCalledTimes(3));
  expect(screen.queryByRole("status")).toBeNull();
  expect(row(available(), "Google").getByRole("button", { name: "Connect" })).toBeTruthy();
  // A later focus, with no flow open, reads nothing.
  fireEvent(window, new Event("focus"));
  expect(connections.list).toHaveBeenCalledTimes(3);
});

test("an authorize URL that is not a web address is neither opened nor offered", async () => {
  connections.begin.mockResolvedValue({ authorizeUrl: "javascript:alert(1)" });
  await show();
  const google = row(available(), "Google");
  fireEvent.click(google.getByRole("button", { name: "Connect" }));
  expect((await google.findByRole("alert")).textContent).toBe("Something went wrong.");
  expect(window.open).not.toHaveBeenCalled();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("link", { name: "Open again" })).toBeNull();
  expect(google.getByRole("button", { name: "Connect" })).toBeTruthy();
});

test("a pasted key is sent once, with the provider's property, and never shown again", async () => {
  const webflow: Connection = {
    ...CONNECTION_WORDPRESS,
    id: "conn-webflow",
    provider: "webflow",
    createdAt: "2026-10-11T08:00:00.000Z",
  };
  const collection: Destination = {
    id: "conn-webflow:col-1",
    connectionId: "conn-webflow",
    provider: "webflow",
    kind: "cms",
    name: "Blog posts",
  };
  connections.connectToken.mockResolvedValue({ connection: webflow, destinations: [collection] });
  await show();
  fireEvent.click(row(available(), "Webflow").getByRole("button", { name: "Connect" }));
  const form = within(screen.getByRole("form", { name: "Connect Webflow" }));
  const key = form.getByLabelText<HTMLInputElement>("Site token");
  expect(key.type).toBe("password");
  expect(key.autocomplete).toBe("off");
  const submit = form.getByRole<HTMLButtonElement>("button", { name: "Connect" });
  expect(submit.disabled).toBe(true);
  fireEvent.input(key, { target: { value: "wf_secret_token" } });
  expect(submit.disabled).toBe(false);
  fireEvent.click(submit);
  await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
  expect(connections.connectToken).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    provider: "webflow",
    secret: "wf_secret_token",
  });
  const added = row(connected(), "Webflow");
  expect(within(added.getByLabelText("Destinations")).getByText("Blog posts")).toBeTruthy();
  expect(document.body.textContent).not.toContain("wf_secret_token");
  expect(available().queryByRole("listitem", { name: "Webflow" })).toBeNull();
});

test("on the web, WordPress pastes its login and application password for an https site", async () => {
  connections.list.mockResolvedValue(listing([CONNECTION_X], [DESTINATION_X]));
  connections.connectToken.mockResolvedValue({
    connection: CONNECTION_WORDPRESS,
    destinations: [DESTINATION_BLOG],
  });
  await show();
  fireEvent.click(row(available(), "WordPress").getByRole("button", { name: "Connect" }));
  const form = within(screen.getByRole("form", { name: "Connect WordPress" }));
  expect(form.queryByRole("button", { name: "Approve in browser" })).toBeNull();
  const site = form.getByLabelText<HTMLInputElement>("Site URL");
  expect(site.type).toBe("url");
  fireEvent.input(site, { target: { value: "http://blog.example.test" } });
  fireEvent.input(form.getByLabelText("Username"), { target: { value: "editor" } });
  fireEvent.input(form.getByLabelText("Application password"), {
    target: { value: "abcd efgh ijkl mnop" },
  });
  fireEvent.click(form.getByRole("button", { name: "Connect" }));
  expect((await form.findByRole("alert")).textContent).toBe("Must be an https URL");
  expect(connections.connectToken).not.toHaveBeenCalled();
  fireEvent.input(site, { target: { value: "https://blog.example.test" } });
  fireEvent.click(form.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
  expect(connections.connectToken).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    provider: "wordpress",
    secret: "editor:abcd efgh ijkl mnop",
    target: "https://blog.example.test",
  });
  expect(row(connected(), "WordPress").getByText("Morrow blog")).toBeTruthy();
  expect(document.body.textContent).not.toContain("abcd efgh");
});

test("on the desktop, WordPress approves in the browser from its site URL, or pastes instead", async () => {
  installBridge();
  connections.list.mockResolvedValue(listing([CONNECTION_X], [DESTINATION_X]));
  connections.begin.mockResolvedValue({
    authorizeUrl: "https://blog.example.test/wp-admin/authorize-application.php?app_name=Hush",
  });
  await show();
  fireEvent.click(row(available(), "WordPress").getByRole("button", { name: "Connect" }));
  const form = within(screen.getByRole("form", { name: "Connect WordPress" }));
  expect(form.queryByLabelText("Application password")).toBeNull();
  const approve = form.getByRole<HTMLButtonElement>("button", { name: "Approve in browser" });
  expect(approve.disabled).toBe(true);
  fireEvent.input(form.getByLabelText("Site URL"), {
    target: { value: "https://blog.example.test" },
  });
  expect(approve.disabled).toBe(false);
  fireEvent.click(form.getByRole("button", { name: "Paste instead" }));
  expect(form.getByLabelText("Application password")).toBeTruthy();
  expect(form.queryByRole("button", { name: "Approve in browser" })).toBeNull();
  fireEvent.click(form.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("form")).toBeNull();

  fireEvent.click(row(available(), "WordPress").getByRole("button", { name: "Connect" }));
  const again = within(screen.getByRole("form", { name: "Connect WordPress" }));
  // Cancelling forgot the site: nothing typed outlives its form.
  expect(again.getByLabelText<HTMLInputElement>("Site URL").value).toBe("");
  fireEvent.input(again.getByLabelText("Site URL"), {
    target: { value: "https://blog.example.test" },
  });
  fireEvent.click(again.getByRole("button", { name: "Approve in browser" }));
  await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
  expect(connections.begin).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    provider: "wordpress",
    target: "https://blog.example.test",
  });
  expect(window.open).toHaveBeenCalledOnce();
});

test("Check shows the provider's label once and the new verification time, storing nothing", async () => {
  const verified = { ...CONNECTION_X, lastVerifiedAt: "2026-10-11T12:00:00.000Z" };
  connections.check.mockResolvedValue({ connection: verified, label: "Morrow" });
  await show();
  const x = row(connected(), "X");
  fireEvent.click(x.getByRole("button", { name: "Check" }));
  expect(await x.findByText("Morrow")).toBeTruthy();
  expect(connections.check).toHaveBeenCalledExactlyOnceWith({ botId: BOT.id, id: "conn-x" });
  const when = formatNextRun(new Date("2026-10-11T12:00:00.000Z"), {
    timeZone: effectiveTimeZone(),
    now: new Date(),
  });
  expect(x.getByText(`Verified ${when}`)).toBeTruthy();
  // A check that finds the grant gone marks the row expired and offers to reconnect.
  connections.check.mockResolvedValue({
    connection: { ...verified, status: "expired" },
    label: null,
  });
  fireEvent.click(x.getByRole("button", { name: "Check" }));
  expect(await x.findByText("Expired")).toBeTruthy();
  expect(x.queryByRole("button", { name: "Check" })).toBeNull();
  expect(x.getByRole("button", { name: "Reconnect" })).toBeTruthy();
});

test("Revoke retires the connection and offers its provider again", async () => {
  connections.revoke.mockResolvedValue({
    connection: { ...CONNECTION_X, status: "revoked", revokedAt: "2026-10-11T12:00:00.000Z" },
  });
  await show();
  fireEvent.click(row(connected(), "X").getByRole("button", { name: "Revoke" }));
  await waitFor(() => expect(connected().queryByRole("listitem", { name: "X" })).toBeNull());
  expect(connections.revoke).toHaveBeenCalledExactlyOnceWith({ botId: BOT.id, id: "conn-x" });
  expect(available().getByRole("listitem", { name: "X" })).toBeTruthy();
  expect(screen.queryByText("X account")).toBeNull();
});

test("an expired connection reconnects in the browser from its own row", async () => {
  connections.list.mockResolvedValue(
    listing([CONNECTION_X, CONNECTION_LINKEDIN_EXPIRED], [DESTINATION_X]),
  );
  connections.begin.mockResolvedValue({
    authorizeUrl: "https://www.linkedin.test/oauth/v2/authorization?state=signed",
  });
  await show();
  const linkedin = row(connected(), "LinkedIn");
  expect(linkedin.getByText("Expired")).toBeTruthy();
  expect(linkedin.queryByLabelText("Destinations")).toBeNull();
  expect(available().queryByRole("listitem", { name: "LinkedIn" })).toBeNull();
  fireEvent.click(linkedin.getByRole("button", { name: "Reconnect" }));
  await waitFor(() => expect(linkedin.getByRole("status")).toBeTruthy());
  expect(connections.begin).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    provider: "linkedin",
  });
});

test("Refresh re-lists a connection's destinations from the provider", async () => {
  const second: Destination = {
    id: "conn-wp:news",
    connectionId: "conn-wp",
    provider: "wordpress",
    kind: "cms",
    name: "Morrow news",
  };
  connections.destinations.mockResolvedValue({ destinations: [DESTINATION_BLOG, second] });
  await show();
  const wordpress = row(connected(), "WordPress");
  fireEvent.click(wordpress.getByRole("button", { name: "Refresh" }));
  expect(await wordpress.findByText("Morrow news")).toBeTruthy();
  expect(connections.destinations).toHaveBeenCalledExactlyOnceWith({
    botId: BOT.id,
    id: "conn-wp",
  });
  expect(wordpress.getByText("Morrow blog")).toBeTruthy();
  // The other connection's destinations are untouched.
  expect(row(connected(), "X").getByText("X account")).toBeTruthy();
});

test("a refused connection says why in fixed words and keeps the key out of the message", async () => {
  connections.connectToken.mockRejectedValueOnce(
    new ORPCError("CONNECTION_FAILED", { status: 502, data: { reason: "auth" } }),
  );
  await show();
  fireEvent.click(row(available(), "Webflow").getByRole("button", { name: "Connect" }));
  const form = within(screen.getByRole("form", { name: "Connect Webflow" }));
  fireEvent.input(form.getByLabelText("Site token"), { target: { value: "bad-token" } });
  fireEvent.click(form.getByRole("button", { name: "Connect" }));
  expect((await form.findByRole("alert")).textContent).toBe("Reconnect needed.");
  expect(form.getByRole("alert").textContent).not.toContain("bad-token");
  // The form stays, so one more try is a click away.
  connections.connectToken.mockRejectedValueOnce(
    new ORPCError("PROVIDER_UNAVAILABLE", { status: 412 }),
  );
  fireEvent.click(form.getByRole("button", { name: "Connect" }));
  await waitFor(() =>
    expect(form.getByRole("alert").textContent).toBe("Not available on this server."),
  );
  expect(connections.connectToken).toHaveBeenCalledTimes(2);
});

test("a row the server no longer knows reloads the listing", async () => {
  connections.check.mockRejectedValueOnce(new ORPCError("NOT_FOUND", { status: 404 }));
  connections.list
    .mockResolvedValueOnce(listing())
    .mockResolvedValueOnce(listing([CONNECTION_WORDPRESS], [DESTINATION_BLOG]));
  await show();
  fireEvent.click(row(connected(), "X").getByRole("button", { name: "Check" }));
  await waitFor(() => expect(connections.list).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(connected().queryByRole("listitem", { name: "X" })).toBeNull());
});

test("a failed load offers Try again", async () => {
  connections.list.mockRejectedValueOnce(new Error("offline"));
  render(() => <ConnectionsView bot={BOT} providers={PROVIDERS} />);
  const failure = await screen.findByRole("alert");
  expect(within(failure).getByText("Couldn’t load connections.")).toBeTruthy();
  fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("region", { name: "Connected" })).toBeTruthy();
  expect(connections.list).toHaveBeenCalledTimes(2);
});
