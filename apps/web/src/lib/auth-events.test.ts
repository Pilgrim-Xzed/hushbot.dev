import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  armSignedOut,
  broadcastAuthChange,
  disarmSignedOut,
  onAuthChange,
  onSignedOut,
  reportUnauthorized,
} from "./auth-events";

beforeEach(() => {
  disarmSignedOut();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("a refused session signs out once until a new sign-in", () => {
  const listener = vi.fn();
  const stop = onSignedOut(listener);

  reportUnauthorized(["bots", "list"]);
  expect(listener).not.toHaveBeenCalled();

  armSignedOut();
  reportUnauthorized(["bots", "list"]);
  reportUnauthorized(["chat", "previews"]);
  expect(listener).toHaveBeenCalledOnce();

  armSignedOut();
  reportUnauthorized(["auth", "me"]);
  expect(listener).toHaveBeenCalledTimes(2);
  stop();
});

test("public procedures and a deliberate sign-out never count as a lost session", () => {
  const listener = vi.fn();
  const stop = onSignedOut(listener);
  armSignedOut();
  reportUnauthorized(["auth", "login"]);
  reportUnauthorized(["auth", "onboard"]);
  reportUnauthorized(["auth", "logout"]);
  expect(listener).not.toHaveBeenCalled();

  disarmSignedOut();
  reportUnauthorized(["bots", "list"]);
  expect(listener).not.toHaveBeenCalled();
  stop();
});

test("without BroadcastChannel, cross-tab changes are a quiet no-op", () => {
  vi.stubGlobal("BroadcastChannel", undefined);
  const listener = vi.fn();
  const stop = onAuthChange(listener);
  expect(() => broadcastAuthChange()).not.toThrow();
  expect(listener).not.toHaveBeenCalled();
  stop();
});

test("only other tabs hear a change, and only the word changed", () => {
  const posted: { from: unknown; data: unknown }[] = [];
  const channels: FakeChannel[] = [];
  class FakeChannel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor(readonly name: string) {
      channels.push(this);
    }
    postMessage(data: unknown) {
      posted.push({ from: this, data });
      for (const channel of channels) {
        if (channel !== this && channel.name === this.name) {
          channel.onmessage?.(new MessageEvent("message", { data }));
        }
      }
    }
    close() {
      channels.splice(channels.indexOf(this), 1);
    }
  }
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  const here = vi.fn();
  const stop = onAuthChange(here);
  const other = new FakeChannel("hush-auth");
  const there = vi.fn();
  other.onmessage = (event) => there(event.data);

  broadcastAuthChange();
  expect(there).toHaveBeenCalledExactlyOnceWith("changed");
  expect(here).not.toHaveBeenCalled();
  expect(posted.map(({ data }) => data)).toEqual(["changed"]);

  other.postMessage("changed");
  other.postMessage("something else");
  expect(here).toHaveBeenCalledOnce();

  stop();
  expect(channels).toEqual([other]);
});
