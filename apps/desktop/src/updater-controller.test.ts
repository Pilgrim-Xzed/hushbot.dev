import { describe, expect, it } from "vitest";
import type { UpdateDisabledReason, UpdateState } from "./bridge.js";
import type { UpdaterBackend } from "./updater-controller.js";
import {
  CHECK_INTERVAL_MS,
  CHECK_JITTER_MS,
  createUpdaterController,
  disabledReason,
  errorCode,
  FOCUS_CHECK_GAP_MS,
  focusCheckDue,
  nextCheckDelay,
  PROGRESS_INTERVAL_MS,
} from "./updater-controller.js";

type Setup = {
  disabled?: UpdateDisabledReason;
  currentVersion?: string;
  found?: { version: string } | null;
  check?: () => Promise<{ version: string } | null>;
  download?: () => Promise<void>;
  install?: () => void;
  online?: boolean;
};

function setup(input: Setup = {}) {
  const calls: string[] = [];
  const states: UpdateState[] = [];
  let clock = 0;
  const backend: UpdaterBackend = {
    check:
      input.check ??
      (async () => {
        calls.push("check");
        return input.found === undefined ? { version: "2.0.0" } : input.found;
      }),
    download:
      input.download ??
      (async () => {
        calls.push("download");
      }),
    install:
      input.install ??
      (() => {
        calls.push("install");
      }),
  };
  const controller = createUpdaterController({
    disabled: input.disabled,
    currentVersion: input.currentVersion ?? "1.0.0",
    backend,
    online: () => input.online ?? true,
    now: () => clock,
  });
  controller.subscribe((state) => states.push(state));
  return {
    controller,
    calls,
    states,
    statuses: () => states.map((state) => state.status),
    now: () => clock,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe("updater controller", () => {
  it("checks, downloads and publishes one ready state", async () => {
    const app = setup();
    await app.controller.check();
    expect(app.calls).toEqual(["check", "download"]);
    expect(app.statuses()).toEqual(["idle", "checking", "downloading", "ready"]);
    expect(app.controller.state()).toEqual({ status: "ready", version: "2.0.0" });
  });

  it("is up to date when the feed has nothing newer or names the running version", async () => {
    const none = setup({ found: null });
    await none.controller.check();
    expect(none.calls).toEqual(["check"]);
    expect(none.controller.state()).toEqual({ status: "up-to-date" });

    const same = setup({ found: { version: "1.0.0" } });
    await same.controller.check();
    expect(same.calls).toEqual(["check"]);
    expect(same.controller.state()).toEqual({ status: "up-to-date" });
  });

  it("coalesces concurrent checks and keeps a ready update instead of re-checking", async () => {
    const app = setup();
    await Promise.all([app.controller.check(), app.controller.check(), app.controller.check()]);
    expect(app.calls).toEqual(["check", "download"]);
    await app.controller.check();
    expect(app.calls).toEqual(["check", "download"]);
    expect(app.controller.state()).toEqual({ status: "ready", version: "2.0.0" });
  });

  it("stays disabled with its reason and never touches the backend", async () => {
    for (const reason of ["development", "location"] as const) {
      const app = setup({ disabled: reason });
      expect(await app.controller.check()).toEqual({ status: "disabled", reason });
      expect(await app.controller.install()).toEqual({ status: "disabled", reason });
      expect(app.controller.lastCheckStarted()).toBeUndefined();
      expect(app.calls).toEqual([]);
      expect(app.states).toEqual([{ status: "disabled", reason }]);
    }
  });

  it("records when a check really starts, never when a call is coalesced or ignored", async () => {
    let resolveCheck = (_found: { version: string } | null) => {};
    const app = setup({
      check: () =>
        new Promise((resolve) => {
          resolveCheck = resolve;
        }),
    });
    expect(app.controller.lastCheckStarted()).toBeUndefined();
    app.tick(1000);
    const first = app.controller.check();
    expect(app.controller.lastCheckStarted()).toBe(1000);
    app.tick(FOCUS_CHECK_GAP_MS);
    // Coalesced into the running check: the start time stays.
    void app.controller.check();
    expect(app.controller.lastCheckStarted()).toBe(1000);
    resolveCheck(null);
    expect(await first).toEqual({ status: "up-to-date" });
    app.tick(1);
    const second = app.controller.check();
    expect(app.controller.lastCheckStarted()).toBe(1001 + FOCUS_CHECK_GAP_MS);
    resolveCheck({ version: "2.0.0" });
    expect(await second).toEqual({ status: "ready", version: "2.0.0" });
    // A ready update is never re-checked, so its start time stays too.
    app.tick(FOCUS_CHECK_GAP_MS);
    await app.controller.check();
    expect(app.controller.lastCheckStarted()).toBe(1001 + FOCUS_CHECK_GAP_MS);
  });

  it("reports a failed check as a feed error, or offline without a network, never a message", async () => {
    const feed = setup({
      check: async () => {
        throw new Error("HttpError: 500 at https://host/latest-mac.yml");
      },
    });
    expect(await feed.controller.check()).toEqual({ status: "error", code: "feed" });
    expect(JSON.stringify(feed.states)).not.toContain("host");

    const offline = setup({
      check: async () => {
        throw new Error("boom");
      },
      online: false,
    });
    expect(await offline.controller.check()).toEqual({ status: "error", code: "offline" });

    const dns = setup({
      check: async () => {
        throw Object.assign(new Error("getaddrinfo ENOTFOUND host"), { code: "ENOTFOUND" });
      },
    });
    expect(await dns.controller.check()).toEqual({ status: "error", code: "offline" });
  });

  it("reports a failed download and can check again afterwards", async () => {
    let fail = true;
    const app = setup({
      download: async () => {
        if (fail) throw new Error("disk full");
      },
    });
    expect(await app.controller.check()).toEqual({ status: "error", code: "download" });
    fail = false;
    expect(await app.controller.check()).toEqual({ status: "ready", version: "2.0.0" });
    expect(app.statuses()).toEqual([
      "idle",
      "checking",
      "downloading",
      "error",
      "checking",
      "downloading",
      "ready",
    ]);
  });

  it("throttles download progress to four times a second and clamps it", async () => {
    let resolveDownload = () => {};
    const app = setup({
      download: () =>
        new Promise<void>((resolve) => {
          resolveDownload = resolve;
        }),
    });
    const checking = app.controller.check();
    await Promise.resolve();
    expect(app.controller.state()).toEqual({ status: "downloading", percent: 0 });
    app.controller.progress(10);
    expect(app.controller.state()).toEqual({ status: "downloading", percent: 0 });
    app.tick(PROGRESS_INTERVAL_MS);
    app.controller.progress(10.4);
    expect(app.controller.state()).toEqual({ status: "downloading", percent: 10 });
    app.tick(PROGRESS_INTERVAL_MS - 1);
    app.controller.progress(50);
    expect(app.controller.state()).toEqual({ status: "downloading", percent: 10 });
    app.tick(1);
    app.controller.progress(250);
    expect(app.controller.state()).toEqual({ status: "downloading", percent: 100 });
    resolveDownload();
    await checking;
    app.controller.progress(99);
    expect(app.controller.state()).toEqual({ status: "ready", version: "2.0.0" });
    expect(app.statuses().filter((status) => status === "downloading")).toHaveLength(3);
  });

  it("installs only from ready and stays installing while the installer runs", async () => {
    const app = setup();
    expect(await app.controller.install()).toEqual({ status: "idle" });
    await app.controller.check();
    expect(await app.controller.install()).toEqual({ status: "installing" });
    expect(app.calls).toEqual(["check", "download", "install"]);
    expect(await app.controller.check()).toEqual({ status: "installing" });
    expect(await app.controller.install()).toEqual({ status: "installing" });
    expect(app.calls).toEqual(["check", "download", "install"]);
  });

  it("reports an install that cannot start or fails later as an install error", async () => {
    const throws = setup({
      install: () => {
        throw new Error("not in Applications");
      },
    });
    await throws.controller.check();
    expect(await throws.controller.install()).toEqual({ status: "error", code: "install" });

    const later = setup();
    await later.controller.check();
    await later.controller.install();
    later.controller.installFailed();
    expect(later.controller.state()).toEqual({ status: "error", code: "install" });
    later.controller.installFailed();
    expect(later.statuses().filter((status) => status === "error")).toHaveLength(1);
    // A re-check finds the cached download again and the user can retry.
    expect(await later.controller.check()).toEqual({ status: "ready", version: "2.0.0" });
  });

  it("returns a stalled install to ready with the found version, and lets the user ask again", async () => {
    const app = setup();
    app.controller.installStalled();
    expect(app.controller.state()).toEqual({ status: "idle" });
    await app.controller.check();
    await app.controller.install();
    app.controller.installStalled();
    expect(app.controller.state()).toEqual({ status: "ready", version: "2.0.0" });
    app.controller.installStalled();
    expect(app.statuses()).toEqual([
      "idle",
      "checking",
      "downloading",
      "ready",
      "installing",
      "ready",
    ]);
    // Nothing failed, so no error is ever published and no re-check is needed.
    expect(await app.controller.check()).toEqual({ status: "ready", version: "2.0.0" });
    expect(await app.controller.install()).toEqual({ status: "installing" });
    expect(app.calls).toEqual(["check", "download", "install", "install"]);
    // A stall after an error, or an error after a stall, does not undo the other.
    app.controller.installFailed();
    app.controller.installStalled();
    expect(app.controller.state()).toEqual({ status: "error", code: "install" });
  });

  it("replays the current state to a late subscriber and stops after unsubscribe", async () => {
    const app = setup();
    await app.controller.check();
    const seen: UpdateState[] = [];
    const unsubscribe = app.controller.subscribe((state) => seen.push(state));
    expect(seen).toEqual([{ status: "ready", version: "2.0.0" }]);
    unsubscribe();
    await app.controller.install();
    expect(seen).toHaveLength(1);
  });
});

describe("errorCode", () => {
  it("maps the phase, the network and nothing else", () => {
    expect(errorCode("check", new Error("x"), true)).toBe("feed");
    expect(errorCode("download", new Error("x"), true)).toBe("download");
    expect(errorCode("check", new Error("x"), false)).toBe("offline");
    expect(errorCode("download", { code: "ERR_INTERNET_DISCONNECTED" }, true)).toBe("offline");
    expect(errorCode("check", { code: "ENOENT" }, true)).toBe("feed");
    expect(errorCode("check", null, true)).toBe("feed");
  });
});

describe("nextCheckDelay", () => {
  it("stays within an hour give or take five minutes", () => {
    expect(CHECK_INTERVAL_MS).toBe(60 * 60 * 1000);
    expect(CHECK_JITTER_MS).toBe(5 * 60 * 1000);
    expect(nextCheckDelay(() => 0)).toBe(CHECK_INTERVAL_MS - CHECK_JITTER_MS);
    expect(nextCheckDelay(() => 0.5)).toBe(CHECK_INTERVAL_MS);
    expect(nextCheckDelay(() => 1)).toBe(CHECK_INTERVAL_MS + CHECK_JITTER_MS);
    for (let i = 0; i < 50; i += 1) {
      const delay = nextCheckDelay();
      expect(delay).toBeGreaterThanOrEqual(CHECK_INTERVAL_MS - CHECK_JITTER_MS);
      expect(delay).toBeLessThanOrEqual(CHECK_INTERVAL_MS + CHECK_JITTER_MS);
    }
  });
});

describe("focusCheckDue", () => {
  it("checks on focus only when nothing has run for fifteen minutes", () => {
    expect(FOCUS_CHECK_GAP_MS).toBe(15 * 60 * 1000);
    expect(focusCheckDue(undefined, 0)).toBe(true);
    expect(focusCheckDue(1000, 1000)).toBe(false);
    expect(focusCheckDue(1000, 1000 + FOCUS_CHECK_GAP_MS - 1)).toBe(false);
    expect(focusCheckDue(1000, 1000 + FOCUS_CHECK_GAP_MS)).toBe(true);
  });

  it("never resets on calls the controller ignores", async () => {
    const app = setup();
    const due = () => focusCheckDue(app.controller.lastCheckStarted(), app.now());
    expect(due()).toBe(true);
    await app.controller.check();
    expect(app.controller.state()).toEqual({ status: "ready", version: "2.0.0" });
    expect(due()).toBe(false);
    // A call while ready is ignored by the controller and leaves the gap where it was.
    app.tick(FOCUS_CHECK_GAP_MS - 1);
    await app.controller.check();
    app.tick(1);
    expect(due()).toBe(true);
    expect(app.calls).toEqual(["check", "download"]);
  });
});

describe("disabledReason", () => {
  const release = { feed: true, packaged: true, platform: "darwin", inApplications: () => true };

  it("is undefined for a packaged release with a feed in Applications, or off macOS", () => {
    expect(disabledReason(release)).toBeUndefined();
    expect(
      disabledReason({
        ...release,
        platform: "win32",
        inApplications: () => {
          throw new Error("macOS only");
        },
      }),
    ).toBeUndefined();
  });

  it("calls an unpackaged build or one without a feed development, before asking about Applications", () => {
    const outside = { ...release, inApplications: () => false };
    expect(disabledReason({ ...outside, packaged: false })).toBe("development");
    expect(disabledReason({ ...outside, feed: false })).toBe("development");
  });

  it("calls a macOS release outside Applications location", () => {
    expect(disabledReason({ ...release, inApplications: () => false })).toBe("location");
    expect(disabledReason({ ...release, platform: "linux", inApplications: () => false })).toBe(
      undefined,
    );
  });
});
