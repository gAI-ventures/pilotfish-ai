import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AttachError, attachSpecProblem, attachSteps, DebuggingOffError, devToolsActivePort, inspectPage, parseDevToolsActivePort, resolveAttachTarget, userDataDir } from "./attach.js";

const PATH = "/devtools/browser/0b6f2c1e-2d1a-4a77-9d3e-5f0b7c1a9e21";

/** A home whose config dir holds the named browsers' user data dirs, as on a Linux desktop. */
function linuxHome(files: Record<string, string>): { home: string; env: Record<string, string> } {
  const home = mkdtempSync(join(tmpdir(), "pf-attach-home-"));
  const config = join(home, ".config");
  for (const [dir, text] of Object.entries(files)) {
    mkdirSync(join(config, dir), { recursive: true });
    writeFileSync(join(config, dir, "DevToolsActivePort"), text);
  }
  return { home, env: {} };
}

describe("finding a running browser to attach to", () => {
  it("reads a DevToolsActivePort file: the port, then the browser endpoint's path", () => {
    expect(parseDevToolsActivePort(`9222\n${PATH}`)).toEqual({ port: 9222, path: PATH });
    expect(parseDevToolsActivePort(`51234\r\n${PATH}\r\n`)).toEqual({ port: 51234, path: PATH });
    expect(parseDevToolsActivePort("9222")).toBeNull();
    expect(parseDevToolsActivePort(`0\n${PATH}`)).toBeNull();
    expect(parseDevToolsActivePort(`70000\n${PATH}`)).toBeNull();
    expect(parseDevToolsActivePort("9222\n/json/version")).toBeNull();
    expect(devToolsActivePort(join(tmpdir(), "pf-no-such-profile"))).toBeNull();
  });

  it("knows where each browser keeps its user data on Windows, macOS and Linux", () => {
    const win = { platform: "win32" as const, env: { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, home: "C:\\Users\\a" };
    expect(userDataDir("chrome", win)).toBe("C:\\Users\\a\\AppData\\Local\\Google\\Chrome\\User Data");
    expect(userDataDir("brave", win)).toBe("C:\\Users\\a\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data");
    expect(userDataDir("edge", win)).toBe("C:\\Users\\a\\AppData\\Local\\Microsoft\\Edge\\User Data");
    expect(userDataDir("chrome-canary", win)).toBe("C:\\Users\\a\\AppData\\Local\\Google\\Chrome SxS\\User Data");
    const mac = { platform: "darwin" as const, env: {}, home: "/Users/a" };
    expect(userDataDir("chrome", mac)).toBe(join("/Users/a", "Library", "Application Support", "Google", "Chrome"));
    expect(userDataDir("edge", mac)).toBe(join("/Users/a", "Library", "Application Support", "Microsoft Edge"));
    const linux = { platform: "linux" as const, env: {}, home: "/home/a" };
    expect(userDataDir("chrome", linux)).toBe(join("/home/a", ".config", "google-chrome"));
    expect(userDataDir("brave", { ...linux, env: { XDG_CONFIG_HOME: "/cfg" } })).toBe(join("/cfg", "BraveSoftware", "Brave-Browser"));
    expect(userDataDir("chrome-canary", linux)).toBeNull();
    expect(inspectPage("brave")).toBe("brave://inspect/#remote-debugging");
    expect(inspectPage("edge")).toBe("edge://inspect/#remote-debugging");
    expect(inspectPage("chromium")).toBe("chrome://inspect/#remote-debugging");
  });

  it("attaches to a named browser whose debugging server answers, and says how to turn it on when it does not", async () => {
    const { home, env } = linuxHome({ "BraveSoftware/Brave-Browser": `40111\n${PATH}\n` });
    const open = async (port: number) => port === 40111;
    const t = await resolveAttachTarget("brave", { platform: "linux", env, home, portOpen: open });
    expect(t).toEqual({ wsUrl: `ws://127.0.0.1:40111${PATH}`, label: "Brave", inspect: "brave://inspect/#remote-debugging" });
    // Case and spaces do not matter.
    expect((await resolveAttachTarget("  Brave ", { platform: "linux", env, home, portOpen: open })).label).toBe("Brave");
    // Chrome is not running with it on: the person is told every step, in order, the Allow pop-up included.
    const off = resolveAttachTarget("chrome", { platform: "linux", env, home, portOpen: open });
    await expect(off).rejects.toBeInstanceOf(DebuggingOffError);
    await expect(off).rejects.toBeInstanceOf(AttachError);
    await expect(off).rejects.toThrow(
      "Google Chrome is not running with remote debugging on. To let pilotfish work in it: 1. Open Google Chrome (version 144 or later) and go to chrome://inspect/#remote-debugging. 2. Turn remote debugging on there (it stays on until you turn it off). 3. When Google Chrome asks whether to allow pilotfish to connect, click Allow (it asks once each time pilotfish starts working in it).",
    );
    const err = (await off.catch((e: unknown) => e)) as DebuggingOffError;
    expect(err.label).toBe("Google Chrome");
    expect(err.steps).toEqual(attachSteps("chrome"));
  });

  it("gives the steps for each browser's own inspect page, and a generic set when it is not known which", () => {
    expect(attachSteps("brave")[0]).toBe("Open Brave (version 144 or later) and go to brave://inspect/#remote-debugging.");
    expect(attachSteps("edge")[2]).toBe("When Microsoft Edge asks whether to allow pilotfish to connect, click Allow (it asks once each time pilotfish starts working in it).");
    expect(attachSteps()[0]).toBe("Open your browser (version 144 or later) and go to chrome://inspect/#remote-debugging (edge://… in Edge, brave://… in Brave).");
    expect(attachSteps()).toHaveLength(3);
  });

  it("never takes a file a closed browser left behind (nothing answers on its port)", async () => {
    const { home, env } = linuxHome({ "google-chrome": `40222\n${PATH}` });
    await expect(resolveAttachTarget("chrome", { platform: "linux", env, home, portOpen: async () => false })).rejects.toThrow(/not running with remote debugging on/);
  });

  it("auto takes the first browser found with its server on, everyday browsers first", async () => {
    const { home, env } = linuxHome({ "google-chrome": `40301\n${PATH}`, "BraveSoftware/Brave-Browser": `40302\n${PATH}`, chromium: `40303\n${PATH}` });
    // Chrome's file is stale: Brave (before Chromium) is the one.
    const t = await resolveAttachTarget("auto", { platform: "linux", env, home, portOpen: async (p) => p !== 40301 });
    expect(t.label).toBe("Brave");
    expect(t.wsUrl).toBe(`ws://127.0.0.1:40302${PATH}`);
    await expect(resolveAttachTarget("auto", { platform: "linux", env, home, portOpen: async () => false })).rejects.toThrow(/No running browser with remote debugging on was found/);
  });

  it("reads a user data directory given as a path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pf-attach-profile-"));
    writeFileSync(join(dir, "DevToolsActivePort"), `40400\n${PATH}`);
    expect((await resolveAttachTarget(dir, { portOpen: async () => true })).wsUrl).toBe(`ws://127.0.0.1:40400${PATH}`);
    await expect(resolveAttachTarget(dir, { portOpen: async () => false })).rejects.toThrow(/No browser with remote debugging on is running on the profile directory/);
    // A profile inside it (chrome://version's "Profile Path", …\User Data\Default) finds the file one folder up.
    mkdirSync(join(dir, "Default"));
    expect((await resolveAttachTarget(join(dir, "Default"), { portOpen: async () => true })).wsUrl).toBe(`ws://127.0.0.1:40400${PATH}`);
  });

  it("takes a debugging address: a WebSocket as given, an http address, host:port or a port through /json/version", async () => {
    expect(await resolveAttachTarget(`ws://127.0.0.1:9222${PATH}`)).toEqual({ wsUrl: `ws://127.0.0.1:9222${PATH}`, label: "the browser at 127.0.0.1:9222" });
    const asked: string[] = [];
    const fetch = async (url: string) => {
      asked.push(url);
      return { ok: true, status: 200, json: async () => ({ Browser: "Chrome/158", webSocketDebuggerUrl: `ws://127.0.0.1:9333${PATH}` }) };
    };
    expect((await resolveAttachTarget("http://127.0.0.1:9333/", { fetch })).wsUrl).toBe(`ws://127.0.0.1:9333${PATH}`);
    expect((await resolveAttachTarget("9333", { fetch })).label).toBe("the browser at 127.0.0.1:9333");
    expect((await resolveAttachTarget("localhost:9333", { fetch })).label).toBe("the browser at localhost:9333");
    expect(asked).toEqual(["http://127.0.0.1:9333/json/version", "http://127.0.0.1:9333/json/version", "http://localhost:9333/json/version"]);
    const down = async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:9444");
    };
    await expect(resolveAttachTarget("9444", { fetch: down })).rejects.toThrow(/Nothing answered at http:\/\/127\.0\.0\.1:9444 .*--remote-debugging-port/);
    const notChrome = async () => ({ ok: true, status: 200, json: async () => ({ hello: "world" }) });
    await expect(resolveAttachTarget("9444", { fetch: notChrome })).rejects.toThrow(/gave no browser endpoint/);
    const refused = async () => ({ ok: false, status: 403, json: async () => ({}) });
    await expect(resolveAttachTarget("9444", { fetch: refused })).rejects.toThrow(/answered HTTP 403/);
    // Secure and IPv6 addresses, as given.
    expect((await resolveAttachTarget(`wss://browser.example:443${PATH}`)).label).toBe("the browser at browser.example");
    expect((await resolveAttachTarget("[::1]:9222", { fetch })).label).toBe("the browser at [::1]:9222");
    expect((await resolveAttachTarget("https://browser.example:9443", { fetch })).wsUrl).toBe(`ws://127.0.0.1:9333${PATH}`);
  });

  it("checks a setting's form up front, without touching any browser", () => {
    for (const ok of ["chrome", "EDGE", "brave", "auto", "chrome-canary", "9222", "127.0.0.1:9222", "http://127.0.0.1:9222", `ws://127.0.0.1:9222${PATH}`, join(tmpdir(), "profile")]) expect(attachSpecProblem(ok), ok).toBeNull();
    expect(attachSpecProblem("")).toBe("is empty");
    expect(attachSpecProblem("firefox")).toMatch(/must be a browser name \(chrome, chrome-beta, chrome-dev, chrome-canary, chromium, edge, brave, or auto\)/);
    expect(attachSpecProblem("my profile")).not.toBeNull();
  });
});
