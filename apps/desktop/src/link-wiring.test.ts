import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * main.ts and the utility process entry are wired at the source level, as
 * updater.test.ts does for the updater: each assertion pins a privacy or
 * lifecycle property that only shows in a running app.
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

/** Everything the link child loads at runtime. */
const CHILD_MODULES = [
  "./link-child.ts",
  "./link-protocol.ts",
  "./link-policy.ts",
  "./link-limits.ts",
  "./link-rpc.ts",
];

describe("link child", () => {
  it("never logs, never listens and never loads Electron", () => {
    for (const name of CHILD_MODULES) {
      const code = source(name);
      expect(code, name).not.toMatch(/\bconsole\./);
      expect(code, name).not.toMatch(/process\.(stdout|stderr)/);
      expect(code, name).not.toMatch(/\.listen\(|createServer/);
      expect(code, name).not.toMatch(/^import (?!type )[^;]*from "electron"/m);
      const local = [...code.matchAll(/^import (?!type )[^;]*from "\.\/([\w-]+)\.js"/gm)];
      for (const [, module] of local) expect(CHILD_MODULES, name).toContain(`./${module}.ts`);
    }
  });

  it("checks the ALPN and the certificate pin before writing HELLO", () => {
    const secure = body(source("./link-child.ts"), 'socket.once("secureConnect"');
    const pin = secure.indexOf("pinned(socket, target.fingerprint)");
    expect(secure.indexOf("socket.alpnProtocol !== RELAY_ALPN")).toBeGreaterThan(-1);
    expect(pin).toBeGreaterThan(-1);
    expect(pin).toBeLessThan(secure.indexOf("encodeHello("));
    expect(source("./link-child.ts").match(/encodeHello\(/g)).toHaveLength(1);
  });
});

describe("egress wiring", () => {
  const main = source("./main.ts");

  it("forks the child with stdio ignored and hands it credentials only by message", () => {
    const spawn = body(main, "function spawnLinkChild(");
    expect(spawn).toContain(
      'utilityProcess.fork(join(import.meta.dirname, "link-child.js"), [], {',
    );
    expect(spawn).toContain('stdio: "ignore"');
    expect(spawn).not.toMatch(/\benv\b|execArgv/);
    expect(main.match(/utilityProcess\.fork\(/g)).toHaveLength(1);
  });

  it("serves the egress channels to the main window's own frame only", () => {
    expect(body(main, "function forward<")).toContain("if (!isMainSender(event)) return;");
    expect(body(main, "function onEgressSubscribe(")).toContain("forward(event,");
    expect(body(main, "function onEgressUnsubscribe(")).toContain("isMainSender(event)");
    expect(body(main, "async function onEgressSync(")).toContain("isMainSender(event)");
    for (const channel of ["egressSubscribe", "egressUnsubscribe", "egressSync"]) {
      expect(main).toContain(`ipcMain.handle(BRIDGE_CHANNELS.${channel}, on`);
    }
  });

  it("stops the link on sleep and quit, syncs on wake, and kills a lingering child", () => {
    const start = body(main, "function start(");
    expect(start).toContain('powerMonitor.on("suspend", () => egress?.suspend());');
    expect(start).toContain('powerMonitor.on("resume", () => void egress?.resume());');
    expect(start.indexOf("createMainWindow(webUrl);")).toBeLessThan(
      start.indexOf("egress = createLinkController("),
    );
    const beforeQuit = main.slice(main.indexOf('app.on("before-quit"'));
    expect(beforeQuit.slice(0, beforeQuit.indexOf("});"))).toContain("egress?.stop();");
    const willQuit = main.slice(main.indexOf('app.on("will-quit"'));
    expect(willQuit.slice(0, willQuit.indexOf("});"))).toContain("linkProcess?.kill();");
  });
});
