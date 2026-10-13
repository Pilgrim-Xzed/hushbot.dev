import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * main.ts imports Electron, so the hush:// wiring is pinned at the source
 * level, as link-wiring.test.ts does for the egress link: each assertion is a
 * property of the password's path that only shows in a running app.
 */
function source(name: string): string {
  return readFileSync(new URL(name, import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
}

function body(code: string, signature: string): string {
  const start = code.indexOf(signature);
  expect(start).toBeGreaterThan(-1);
  return code.slice(start, code.indexOf("\n}", start));
}

describe("deep link wiring", () => {
  const main = source("./main.ts");

  it("registers the scheme with the OS, in development too, and takes links from every platform", () => {
    expect(main).toContain(
      "protocolClientArgs(process.defaultApp, process.execPath, process.argv, resolve)",
    );
    expect(main).toContain("app.setAsDefaultProtocolClient(...client)");
    const openUrl = main.slice(main.indexOf('app.on("open-url"'));
    expect(openUrl.slice(0, openUrl.indexOf("});"))).toContain("event.preventDefault();");
    expect(openUrl.slice(0, openUrl.indexOf("});"))).toContain("openDeepLink(url);");
    const second = main.slice(main.indexOf('app.on("second-instance"'));
    expect(second.slice(0, second.indexOf("});"))).toContain("deepLinkFromArgv(argv)");
    expect(body(main, "function start(")).toContain(
      "const launchLink = pendingLink ?? deepLinkFromArgv(process.argv);",
    );
  });

  it("registers the scheme before the app is ready, and the macOS listener at module level", () => {
    // The OS can launch the app with a link: both must exist before whenReady resolves.
    const register = main.indexOf("app.setAsDefaultProtocolClient(...client)");
    const openUrl = main.indexOf('app.on("open-url"');
    const ready = main.indexOf("app.whenReady().then(start)");
    expect(register).toBeGreaterThan(-1);
    expect(openUrl).toBeGreaterThan(-1);
    expect(register).toBeLessThan(ready);
    expect(openUrl).toBeLessThan(ready);
    // Neither sits inside start() or another function: top level only.
    expect(main.slice(0, openUrl).lastIndexOf("\nfunction ")).toBeLessThan(
      main.slice(0, openUrl).lastIndexOf("\n}"),
    );
  });

  it("posts the password from main, through the window session, and never hands it to a renderer", () => {
    const open = body(main, "function openDeepLink(");
    expect(open).toContain("const handoff = parseWordPressHandoff(raw);");
    expect(open).toContain("if (!handoff) return;");
    expect(open).toContain(
      "void postWordPressHandoff(sessionFetch, new URL(webUrl).origin, handoff);",
    );
    expect(open).not.toMatch(/\.send\(|loadURL\(|openExternal\(|console\.|ipcMain/);
    expect(main.match(/parseWordPressHandoff\(/g)).toHaveLength(1);
    expect(main.match(/postWordPressHandoff\(/g)).toHaveLength(1);
    expect(main).not.toMatch(/handoff\.(password|login|state|siteUrl)/);
  });

  it("keeps a link that arrives before start() ran, and only one, until the app is set up", () => {
    const open = body(main, "function openDeepLink(");
    // `app.isReady()` is too early: the session handler, permissions and device id come from start().
    expect(open).toContain("if (!started) {");
    expect(open).toContain("pendingLink = raw;");
    expect(open).not.toContain("isReady()");
    expect(main).toContain("let pendingLink: string | null = null;");
    expect(main).toContain("let started = false;");
    const start = body(main, "function start(");
    expect(start).toContain("pendingLink = null;");
    // The flag flips once everything above it exists, and before the launch link is handled.
    const flip = start.indexOf("started = true;");
    expect(flip).toBeGreaterThan(start.indexOf("createMainWindow(webUrl);"));
    expect(flip).toBeGreaterThan(start.indexOf("restrictPermissions();"));
    expect(flip).toBeLessThan(start.indexOf("const launchLink ="));
    expect(main.match(/started = true;/g)).toHaveLength(1);
  });

  it("opens no window for a second launch before start(), but keeps its link", () => {
    const second = main.slice(main.indexOf('app.on("second-instance"'));
    const handler = second.slice(0, second.indexOf("});"));
    expect(handler).toContain("if (started) showMain();");
    expect(handler).toContain("if (link) openDeepLink(link);");
  });

  it("never opens its own scheme in the browser or in a window", () => {
    const lock = body(main, "function lockToOrigin(");
    expect(lock).toContain("if (isAllowedUrl(url)) void shell.openExternal(url);");
    expect(lock).toContain("if (!isSameOrigin(targetUrl, webUrl)) event.preventDefault();");
  });
});
