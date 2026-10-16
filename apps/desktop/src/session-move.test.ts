import type { Cookie, CookiesSetDetails } from "electron";
import { describe, expect, it } from "vitest";
import type { CookieJar } from "./session-move.js";
import { moveSession } from "./session-move.js";

const OLD = "https://app.old.example";
const NEW = "https://app.new.example";
const NAME = "__Host-hush_session";

/** An in-memory jar keyed by origin; enough of Electron's for a move. */
function fakeJar(initial: Record<string, Cookie[]>) {
  const store = new Map(Object.entries(initial));
  const set: CookiesSetDetails[] = [];
  let flushed = 0;
  const jar: CookieJar = {
    get: async (filter) => [...(store.get(new URL(filter.url ?? "").origin) ?? [])],
    set: async (details) => {
      set.push(details);
      const origin = new URL(details.url).origin;
      const others = (store.get(origin) ?? []).filter((c) => c.name !== details.name);
      store.set(origin, [...others, cookie(details.name ?? "", details.value ?? "")]);
    },
    remove: async (url, name) => {
      const origin = new URL(url).origin;
      store.set(
        origin,
        (store.get(origin) ?? []).filter((c) => c.name !== name),
      );
    },
    flushStore: async () => {
      flushed += 1;
    },
  };
  return { jar, store, set, flushed: () => flushed };
}

function cookie(name: string, value: string): Cookie {
  return {
    name,
    value,
    path: "/",
    secure: true,
    httpOnly: true,
    session: false,
    sameSite: "lax",
    expirationDate: 1_900_000_000,
  };
}

describe("moveSession", () => {
  it("moves the session cookie to the new address with its attributes", async () => {
    const { jar, store, set, flushed } = fakeJar({
      [OLD]: [cookie(NAME, "token"), cookie("other", "x")],
    });
    expect(await moveSession(jar, `${OLD}/`, `${NEW}/`)).toBe(true);
    expect(set).toEqual([
      {
        url: NEW,
        name: NAME,
        value: "token",
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "lax",
        expirationDate: 1_900_000_000,
      },
    ]);
    expect(store.get(OLD)?.map((c) => c.name)).toEqual(["other"]);
    expect(flushed()).toBe(1);
  });

  it("keeps a session already at the new address and still drops the old one", async () => {
    const { jar, store, set } = fakeJar({
      [OLD]: [cookie(NAME, "old")],
      [NEW]: [cookie(NAME, "new")],
    });
    expect(await moveSession(jar, OLD, NEW)).toBe(false);
    expect(set).toEqual([]);
    expect(store.get(NEW)?.[0]?.value).toBe("new");
    expect(store.get(OLD)).toEqual([]);
  });

  it("does nothing without a move or without a session to move", async () => {
    const { jar, set, flushed } = fakeJar({ [OLD]: [cookie("other", "x")] });
    expect(await moveSession(jar, undefined, NEW)).toBe(false);
    expect(await moveSession(jar, `${NEW}/path`, NEW)).toBe(false);
    expect(await moveSession(jar, OLD, NEW)).toBe(false);
    expect(set).toEqual([]);
    expect(flushed()).toBe(0);
  });
});
