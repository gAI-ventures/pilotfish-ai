// The open MCP in a browser the person already runs (PILOTFISH_CONNECT, 1 Dec): a real Chromium with its debugging
// server on, started here as the person's own (its profile signed in to a site), and the MCP attached to it. Pilotfish
// works with the person's sign-ins in a window of its own, never attaches to, pauses or closes the person's tabs, works
// in one of them only when asked (browser_tabs), and lets go of the browser instead of closing it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { connect as netConnect, createServer as createNetServer, type AddressInfo, type Socket } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { connect, devToolsActivePort, findChromium, type Browser } from "@pilotfish/browser";
import type { McpConfig } from "./config.js";
import { createMcpServer, type PilotfishMcp } from "./server.js";

const E2E = process.env.PILOTFISH_E2E === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const textOf = (r: unknown): string => ((r as CallToolResult).content ?? []).map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");

const html = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

describe.skipIf(!E2E)("open MCP attached to the person's own browser", () => {
  let site: Server;
  let origin: string;
  const received: string[] = [];
  let chrome: ChildProcess;
  let profile: string;
  /** The person's side of the browser: a client that attaches to nothing (it only opens tabs and lists them). */
  let person: Browser;
  let pf: PilotfishMcp;
  let client: Client;
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 })) as CallToolResult;
  const pages = async () => (await person.root.send("Target.getTargets")).targetInfos.filter((t) => t.type === "page");
  const until = async (ok: () => boolean | Promise<boolean>, ms = 10_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ok()) return true;
      await sleep(100);
    }
    return false;
  };
  const connectClient = async (server: PilotfishMcp) => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.server.connect(serverSide);
    const c = new Client({ name: "e2e", version: "1" });
    await c.connect(clientSide);
    return c;
  };
  const config = (): McpConfig => ({ headless: false, allowedHosts: ["127.0.0.1"], allowPrivateNetwork: true, secrets: {}, interventionTimeoutMs: 30_000, allowScreenshots: true, connect: profile });

  beforeAll(async () => {
    site = createServer((req, res) => {
      const u = req.url ?? "/";
      received.push(u);
      res.setHeader("content-type", "text/html; charset=utf-8");
      if (u.startsWith("/ping")) return void res.end("ok");
      // The person signs in: a session cookie in their own profile.
      if (u.startsWith("/login")) {
        res.setHeader("set-cookie", "who=Ada; Path=/; HttpOnly");
        return void res.end(html("Signed in", "<h1>Signed in</h1>"));
      }
      if (u.startsWith("/account")) {
        const who = /(?:^|;\s*)who=(\w+)/.exec(req.headers.cookie ?? "")?.[1];
        return void res.end(html("Account", who ? `<h1>Account</h1><p>Signed in as ${who}</p>` : "<h1>Account</h1><p>Please sign in</p>"));
      }
      // The person's inbox, with a draft: once they (or pilotfish) archive, leaving asks "Leave site?".
      if (u.startsWith("/inbox"))
        return void res.end(
          html("Inbox", `<h1>Inbox</h1><p>3 new messages</p><textarea>draft reply</textarea><button onclick="fetch('/ping?archived');this.textContent='Archived';window.onbeforeunload=(e)=>{e.preventDefault();e.returnValue='';}">Archive</button>`),
        );
      // A page of the person's with a sign-in popup that closes itself once done.
      if (u.startsWith("/lent")) return void res.end(html("Lent", `<h1>Lent</h1><button onclick="window.open('/popup-close', '_blank')">Sign in with popup</button>`));
      if (u.startsWith("/popup-close")) return void res.end(html("Popup", `<h1>Signing in</h1><script>setTimeout(() => window.close(), 1500)</script>`));
      // A script's window.open (a link with target=_blank is opened in the same tab by the executor).
      if (u.startsWith("/opener")) return void res.end(html("Opener", `<h1>Opener</h1><button onclick="window.open('/account?popup', '_blank')">Open account</button>`));
      res.end(html("Home", "<h1>Home</h1>"));
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

    // The person's browser: their own profile directory, its debugging server on (as chrome://inspect's switch does).
    profile = mkdtempSync(join(tmpdir(), "pf-person-"));
    const exe = process.env["PILOTFISH_CHROME"] ?? findChromium();
    if (!exe) throw new Error("no Chromium found");
    chrome = spawn(exe, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--window-size=1000,700", "about:blank"], { stdio: "ignore" });
    expect(await until(() => !!devToolsActivePort(profile), 20_000)).toBe(true);
    const at = devToolsActivePort(profile)!;
    person = await connect(`ws://127.0.0.1:${at.port}${at.path}`, { ownTabsOnly: true });
    // The person signs in to the site and keeps their inbox open, before pilotfish is anywhere near.
    await person.root.send("Target.createTarget", { url: `${origin}/login` });
    // Its address carries a private query (in the wild, tokens and codes), which no tab list may show.
    await person.root.send("Target.createTarget", { url: `${origin}/inbox?folder=private-notes#mail` });
    // And a tab in a profile of its own (as Incognito is): never listed.
    const { browserContextId } = await person.root.send("Target.createBrowserContext", {});
    await person.root.send("Target.createTarget", { url: `${origin}/ping?private-window`, browserContextId });
    expect(await until(() => received.includes("/login") && received.some((r) => r.startsWith("/inbox")) && received.includes("/ping?private-window"))).toBe(true);
    pf = createMcpServer({ config: config() });
    client = await connectClient(pf);
  }, 60_000);

  afterAll(async () => {
    await client?.close().catch(() => undefined);
    await pf?.close().catch(() => undefined);
    await person?.disconnect().catch(() => undefined);
    chrome?.kill();
    site?.close();
    await sleep(500);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* Chrome may still hold a file on Windows */
    }
  });

  it("opens pages with the person's own sign-ins, in a window of its own, leaving their tabs unattached", async () => {
    const nav = await call("browser_navigate", { url: `${origin}/account` });
    expect(nav.isError, textOf(nav)).toBeFalsy();
    // The person's cookie came with the request: their profile, not a fresh one.
    expect(textOf(nav)).toContain("Signed in as Ada");

    const all = await pages();
    const ours = all.find((t) => t.url === `${origin}/account`)!;
    const inbox = all.find((t) => t.url.startsWith(`${origin}/inbox`))!;
    expect(ours.attached).toBe(true);
    // The person's tabs: never attached (so never paused, scripted or blocked by pilotfish).
    expect(inbox.attached).toBe(false);
    expect(all.find((t) => t.url === `${origin}/login`)!.attached).toBe(false);
    // A window of pilotfish's own: the person's window keeps its tabs as they were.
    const win = async (targetId: string) => (await person.root.send("Browser.getWindowForTarget", { targetId })).windowId;
    expect(await win(ours.targetId)).not.toBe(await win(inbox.targetId));

    // A tab the person opens with no opener right after an action of pilotfish's (Ctrl+T, a bookmark, a link from another
    // app) loads at once (nothing paused it) and is never taken for pilotfish's, even when Chrome puts it in pilotfish's
    // window: as this headless browser does, into the window last used (1 Dec review: such a tab was adopted).
    await call("browser_navigate", { url: `${origin}/account?late` });
    // (Where it lands is the browser's choice: this headless Chrome puts it in the window last used, pilotfish's.)
    await person.root.send("Target.createTarget", { url: `${origin}/ping?later` });
    expect(await until(() => received.includes("/ping?later"), 5_000)).toBe(true);
    await sleep(2_000);
    expect((await pages()).find((t) => t.url === `${origin}/ping?later`)!.attached).toBe(false);
    expect(textOf(await call("browser_tabs"))).not.toMatch(/^t\d+[^\n]*\/ping\b/m);
  });

  it("sizes clicks and screenshots to the window as it is, not a launch size", async () => {
    // Two reads (the screenshot's line, then the page's own): read again while the window was still settling (a tab
    // switch in it, as the previous test's late tab makes), up to three times.
    let seen = "";
    for (let i = 0; i < 3; i++) {
      const shot = textOf(await call("browser_screenshot"));
      const m = /Viewport (\d+)x(\d+) CSS px/.exec(shot);
      expect(m, shot).not.toBeNull();
      const q = textOf(await call("browser_query", { expression: "[document.documentElement.clientWidth, document.documentElement.clientHeight]" }));
      seen = `${m![0]} / ${q}`;
      if (q.includes(`[${m![1]},${m![2]}]`)) break;
      await sleep(500);
    }
    expect(seen).toMatch(/^Viewport (\d+)x(\d+) CSS px \/ \[\1,\2\]/);
    // Not the launch default a browser of pilotfish's own would have (the person's window is 1000x700 here).
    expect(seen).not.toMatch(/^Viewport 1280x800/);
  });

  it("lists the person's own tabs and works in one only when switched to it", async () => {
    const list = textOf(await call("browser_tabs"));
    expect(list).toMatch(/^t1 \(current\) http:\/\/127\.0\.0\.1:\d+\/account\?late$/m);
    // An untitled page: no title (Chrome's would be its whole address, query included).
    expect(list).toMatch(/^u\d+ http:\/\/127\.0\.0\.1:\d+$/m);
    expect(list).not.toContain("later");
    expect(list).toContain("The user's own tabs (switch_to one only when they ask you to work in it):");
    const inboxId = new RegExp(`^(u\\d+) ${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\| Inbox$`, "m").exec(list)?.[1];
    expect(inboxId, list).toBeDefined();
    // A tab is listed by its site only (a path, query or fragment can hold tokens), and a tab in another profile not at all.
    expect(list).not.toContain("private-notes");
    expect(list).not.toContain("/inbox");
    expect(list).not.toContain("private-window");
    // Not a tab of the person's any more once closed or never there: a clear error, nothing attached.
    const none = await call("browser_tabs", { switch_to: "u99" });
    expect(none.isError).toBe(true);
    expect(textOf(none)).toMatch(/No tab u99 of the user's is open now/);

    const sw = await call("browser_tabs", { switch_to: inboxId });
    expect(sw.isError, textOf(sw)).toBeFalsy();
    expect(textOf(sw)).toContain("3 new messages");
    const archive = /\[(e\d+)\]<button[^\n]*Archive/.exec(textOf(sw))?.[1] ?? /\[(e\d+)\][^\n]*Archive/.exec(textOf(sw))?.[1];
    expect(archive, textOf(sw)).toBeDefined();
    const click = await call("browser_click", { ref: archive });
    expect(textOf(click)).toContain("Archived");
    expect(await until(() => received.includes("/ping?archived"), 5_000)).toBe(true);
    const after = textOf(await call("browser_tabs"));
    // A tab pilotfish works in shows its address as its snapshots do.
    expect(after).toMatch(/^t2 \(current\) \(the user's tab\) http:\/\/127\.0\.0\.1:\d+\/inbox\?folder=private-notes$/m);

    // The archive left a draft behind ("Leave site?"): pilotfish never leaves the person's page for them, and says so.
    const leave = textOf(await call("browser_navigate", { url: `${origin}/account?from-inbox` }));
    expect(leave).toContain("The page asked to confirm leaving it (unsaved changes), and the browser stayed on it: the page was not left.");
    const inbox = () => pages().then((all) => all.find((t) => t.url.startsWith(`${origin}/inbox`)));
    expect((await inbox())?.url).toBe(`${origin}/inbox?folder=private-notes#mail`);
    expect(received).not.toContain("/account?from-inbox");

    // Back to pilotfish's own tab: the person's tab is theirs again (let go of, listed as theirs once more).
    expect((await call("browser_tabs", { switch_to: "t1" })).isError).toBeFalsy();
    expect(await until(async () => (await inbox())?.attached === false)).toBe(true);
    const again = textOf(await call("browser_tabs"));
    expect(again).toMatch(new RegExp(`^${inboxId} http://127\\.0\\.0\\.1:\\d+ \\| Inbox$`, "m"));
    expect(again).not.toMatch(/^t2 /m);
  });

  it("follows a tab its own page opens, and browser_close closes only pilotfish's tabs, never the browser", async () => {
    const nav = textOf(await call("browser_navigate", { url: `${origin}/opener` }));
    const link = /\[(e\d+)\][^\n]*Open account/.exec(nav)?.[1];
    expect(link, nav).toBeDefined();
    const opened = textOf(await call("browser_click", { ref: link }));
    // The new tab was opened by pilotfish's page: it is attached, followed and listed as pilotfish's.
    expect(await until(async () => (await pages()).some((t) => t.url === `${origin}/account?popup` && t.attached)), opened).toBe(true);
    expect(textOf(await call("browser_tabs"))).toMatch(/^t3 \(current\) http:\/\/127\.0\.0\.1:\d+\/account\?popup$/m);

    const before = textOf(await call("browser_tabs"));
    const closed = await call("browser_close");
    expect(textOf(closed)).toBe("Closed pilotfish's tabs; your browser stays open with the user's own tabs, still connected. The next call opens a new pilotfish window there.");
    // Pilotfish's own tabs are gone (browser_close waits for that; a loaded runner may take a moment more), every tab of
    // the person's stays, the one it worked in too, and nothing is attached.
    await until(async () => (await pages()).every((t) => !t.url.endsWith("/opener") && !t.url.endsWith("/account?popup") && !t.attached));
    const left = await pages();
    const urls = left.map((t) => t.url);
    expect(urls).not.toContain(`${origin}/opener`);
    expect(urls, before).not.toContain(`${origin}/account?popup`);
    expect(urls).toEqual(expect.arrayContaining([`${origin}/inbox?folder=private-notes#mail`, `${origin}/login`, `${origin}/ping?later`, `${origin}/ping?private-window`]));
    expect(left.filter((t) => t.attached)).toEqual([]);
    // The browser is still running (the person's client still talks to it).
    expect((await person.root.send("Browser.getVersion")).product).toMatch(/Chrome|Headless/);
  });

  it("asks the browser to allow it once per session: after browser_close the next call reuses the connection, in a new window", async () => {
    // One connection so far (one Allow), kept through browser_close.
    expect(pf.session.attaches).toBe(1);
    const again = await call("browser_navigate", { url: `${origin}/account?again` });
    expect(textOf(again)).toContain("Signed in as Ada");
    expect(pf.session.attaches).toBe(1);
    const ours = (await pages()).find((t) => t.url === `${origin}/account?again`)!;
    expect(ours.attached).toBe(true);
    // The person closes pilotfish's window: the next call works in a new one.
    await person.root.send("Target.closeTarget", { targetId: ours.targetId });
    expect(await until(async () => !(await pages()).some((t) => t.targetId === ours.targetId))).toBe(true);
    const reopened = await call("browser_navigate", { url: `${origin}/account?reopened` });
    expect(reopened.isError, textOf(reopened)).toBeFalsy();
    expect(textOf(reopened)).toContain("Signed in as Ada");
    expect(pf.session.attaches).toBe(1);

    // The client goes away: pilotfish lets go and leaves its tab where the person can see what was done.
    await client.close();
    await pf.close();
    expect(await until(async () => (await pages()).every((t) => !t.attached))).toBe(true);
    expect((await pages()).map((t) => t.url)).toContain(`${origin}/account?reopened`);
    pf = createMcpServer({ config: config() });
    client = await connectClient(pf);
  });

  it("keeps the person's tab while a popup it opened there is open, and is back in it when the popup closes itself", async () => {
    await person.root.send("Target.createTarget", { url: `${origin}/lent` });
    expect(await until(() => received.includes("/lent"))).toBe(true);
    const list = textOf(await call("browser_tabs"));
    const id = new RegExp(`^(u\\d+) ${origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\| Lent$`, "m").exec(list)?.[1];
    expect(id, list).toBeDefined();
    const sw = textOf(await call("browser_tabs", { switch_to: id }));
    const button = /\[(e\d+)\][^\n]*Sign in with popup/.exec(sw)?.[1];
    expect(button, sw).toBeDefined();
    await call("browser_click", { ref: button });
    const lent = async () => (await pages()).find((t) => t.url === `${origin}/lent`);
    // The popup is pilotfish's (its action opened it), and the person's tab stays worked in while it is open.
    expect(await until(async () => (await pages()).some((t) => t.url === `${origin}/popup-close` && t.attached))).toBe(true);
    expect((await lent())?.attached).toBe(true);
    // The popup closes itself: back in the person's tab, not pilotfish's own (1 Dec review: it fell back to t1).
    expect(await until(async () => !(await pages()).some((t) => t.url === `${origin}/popup-close`), 10_000)).toBe(true);
    expect(textOf(await call("browser_tabs"))).toMatch(/^t\d+ \(current\) \(the user's tab\) http:\/\/127\.0\.0\.1:\d+\/lent$/m);
    // Working in pilotfish's own tab again: the person's tab is theirs again.
    expect((await call("browser_tabs", { switch_to: "t1" })).isError).toBeFalsy();
    expect(await until(async () => (await lent())?.attached === false)).toBe(true);
  });

  /** A browser of the person's that starts later on `dir` (its remote debugging turned on then). */
  const startLater = (dir: string): ChildProcess => {
    const exe = process.env["PILOTFISH_CHROME"] ?? findChromium()!;
    return spawn(exe, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "about:blank"], { stdio: "ignore" });
  };

  it("gives the setup steps first when remote debugging is off, and browser_resume carries on once it is on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pf-person-off-"));
    const off = createMcpServer({ config: { ...config(), connect: dir } });
    const c = await connectClient(off);
    const call2 = async (name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args }, undefined, { timeout: 60_000 })) as CallToolResult;
    const r = await call2("browser_navigate", { url: `${origin}/account` });
    expect(r.isError).toBe(true);
    const steps = textOf(r);
    expect(steps).toMatch(/^NEEDS A PERSON: pilotfish works in the user's own browser, and it is not reachable: its remote debugging is off \(or it is not running\)\. Tell the user these steps, in order:\n1\. Open your browser \(version 144 or later\) and go to chrome:\/\/inspect\/#remote-debugging/);
    expect(steps).toContain("\n2. Turn remote debugging on there (it stays on until you turn it off).");
    expect(steps).toContain("\n3. When your browser asks whether to allow pilotfish to connect, click Allow");
    expect(steps).toMatch(/\nThen call browser_resume: it waits until the browser is reachable/);
    expect(off.session.attaches).toBe(0);

    // The person turns it on a moment later; browser_resume waits for it and attaches.
    let later: ChildProcess | undefined;
    const timer = setTimeout(() => void (later = startLater(dir)), 1_500);
    try {
      const resumed = await call2("browser_resume", { timeout_s: 30 });
      expect(resumed.isError, textOf(resumed)).toBeFalsy();
      expect(textOf(resumed)).toMatch(/^Attached to your browser\. The page:/);
      expect(off.session.attaches).toBe(1);
      const nav = await call2("browser_navigate", { url: `${origin}/account?after-setup` });
      expect(nav.isError, textOf(nav)).toBeFalsy();
    } finally {
      clearTimeout(timer);
      await c.close();
      await off.close();
      later?.kill();
      await sleep(500);
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* Chrome may still hold a file on Windows */
      }
    }
  }, 90_000);

  it("asks a client that can ask, waits while the person turns remote debugging on, and carries on in the same call", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pf-person-ask-"));
    const off = createMcpServer({ config: { ...config(), connect: dir } });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await off.server.connect(serverSide);
    const c = new Client({ name: "e2e-elicit", version: "1" }, { capabilities: { elicitation: { form: {} } } });
    const asked: string[] = [];
    let later: ChildProcess | undefined;
    c.setRequestHandler(ElicitRequestSchema, async (req) => {
      asked.push(String(req.params.message));
      // The person does the steps, then says so.
      later = startLater(dir);
      return { action: "accept", content: { done: true } };
    });
    await c.connect(clientSide);
    try {
      const nav = (await c.callTool({ name: "browser_navigate", arguments: { url: `${origin}/account?asked` } }, undefined, { timeout: 60_000 })) as CallToolResult;
      expect(nav.isError, textOf(nav)).toBeFalsy();
      expect(textOf(nav)).toContain("/account?asked");
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatch(/^pilotfish works in your own browser, and its remote debugging is off\. Please:\n1\. Open your browser/);
      expect(off.session.attaches).toBe(1);
    } finally {
      await c.close();
      await off.close();
      later?.kill();
      await sleep(500);
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* Chrome may still hold a file on Windows */
      }
    }
  }, 90_000);

  /**
   * A stand-in for the browser's "Allow remote debugging?" pop-up in front of the person's browser: each connection is
   * held, as the browser holds it while its pop-up waits, until allow() carries it on to the browser or deny() drops it
   * (Cancel). `asks` counts connections that asked (sent their upgrade): each is one pop-up.
   */
  const allowGate = async () => {
    const at = devToolsActivePort(profile)!;
    type Held = { sock: Socket; buf: Buffer[]; piped: boolean };
    const held: Held[] = [];
    let allowed = false;
    let asks = 0;
    let gone = 0;
    const pipe = (h: Held) => {
      h.piped = true;
      const up = netConnect(at.port, "127.0.0.1");
      up.on("error", () => undefined);
      for (const b of h.buf) up.write(b);
      h.sock.on("data", (d) => up.write(d));
      up.on("data", (d) => h.sock.write(d));
      h.sock.on("close", () => up.destroy());
      up.on("close", () => h.sock.destroy());
    };
    const server = createNetServer((sock) => {
      sock.on("error", () => undefined);
      const h: Held = { sock, buf: [], piped: false };
      let asked = false;
      sock.once("data", () => {
        asked = true;
        asks++;
      });
      sock.on("data", (d) => {
        if (!h.piped) h.buf.push(Buffer.from(d));
      });
      // A connection that only checked the port (never asked) is no pop-up.
      sock.on("close", () => {
        if (asked) gone++;
      });
      if (allowed) pipe(h);
      else held.push(h);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const dir = mkdtempSync(join(tmpdir(), "pf-person-gate-"));
    writeFileSync(join(dir, "DevToolsActivePort"), `${(server.address() as AddressInfo).port}\n${at.path}\n`);
    return {
      dir,
      get asks() {
        return asks;
      },
      /** Connections that asked and are closed again (a pop-up gone with its request, or a connection ended). */
      get gone() {
        return gone;
      },
      allow() {
        allowed = true;
        for (const h of held.splice(0)) pipe(h);
      },
      deny() {
        for (const h of held.splice(0)) h.sock.destroy();
      },
      close() {
        for (const h of held.splice(0)) h.sock.destroy();
        server.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  };

  it("keeps the browser's Allow pop-up up across calls, takes the same request up once allowed, and asks once per session", async () => {
    const gate = await allowGate();
    const held = createMcpServer({ config: { ...config(), connect: gate.dir }, attachWaitMs: 1_500, allowHoldMs: 120_000 });
    const c = await connectClient(held);
    const progress: string[] = [];
    const call3 = async (name: string, args: Record<string, unknown> = {}) =>
      (await c.callTool({ name, arguments: args }, undefined, { timeout: 60_000, onprogress: (p) => void progress.push(String(p.message ?? "")) })) as CallToolResult;
    try {
      // Nobody has answered yet: the call says so and returns, and the request stays (one pop-up).
      const first = await call3("browser_navigate", { url: `${origin}/account?held` });
      expect(first.isError).toBe(true);
      expect(textOf(first)).toBe(
        'NEEDS A PERSON: Your browser is showing an "Allow remote debugging?" pop-up for pilotfish and is waiting for the user\'s answer. Tell the user to click Allow in it (not Cancel); it stays up for about 2 min. Then call browser_resume: it takes up this same request, with no new pop-up.',
      );
      expect(progress).toContain("Your browser is asking whether to allow pilotfish to control it: click Allow in its pop-up.");
      expect(gate.asks).toBe(1);
      expect(gate.gone).toBe(0);
      // Another call before the answer: the same request and pop-up, never a second one.
      const second = await call3("browser_navigate", { url: `${origin}/account?held` });
      expect(textOf(second)).toMatch(/^NEEDS A PERSON: Your browser is showing an "Allow remote debugging\?" pop-up/);
      expect(progress).toContain("Your browser is still showing its pop-up asking whether to allow pilotfish to control it: click Allow in its pop-up.");
      expect(gate.asks).toBe(1);
      // The person clicks Allow while no call waits; browser_resume takes the allowed connection up.
      gate.allow();
      const resumed = await call3("browser_resume", { timeout_s: 30 });
      expect(resumed.isError, textOf(resumed)).toBeFalsy();
      expect(textOf(resumed)).toMatch(/^Attached to your browser\. The page:/);
      expect(held.session.attaches).toBe(1);
      const nav = await call3("browser_navigate", { url: `${origin}/account?held` });
      expect(textOf(nav)).toContain("Signed in as Ada");
      // Allow once per session: browser_close, then work again, on the same connection (no second pop-up).
      expect(textOf(await call3("browser_close"))).toMatch(/^Closed pilotfish's tabs; your browser stays open/);
      const again = await call3("browser_navigate", { url: `${origin}/account?after-close` });
      expect(again.isError, textOf(again)).toBeFalsy();
      expect(textOf(again)).toContain("Signed in as Ada");
      expect(gate.asks).toBe(1);
      expect(held.session.attaches).toBe(1);
    } finally {
      await c.close();
      await held.close();
      gate.close();
    }
  });

  it("says Cancel was chosen when the person refuses, and the next call asks again", async () => {
    const gate = await allowGate();
    const refused = createMcpServer({ config: { ...config(), connect: gate.dir }, attachWaitMs: 15_000, allowHoldMs: 120_000 });
    const c = await connectClient(refused);
    try {
      const cancel = setTimeout(() => gate.deny(), 1_000);
      const r = (await c.callTool({ name: "browser_navigate", arguments: { url: `${origin}/account` } }, undefined, { timeout: 60_000 })) as CallToolResult;
      clearTimeout(cancel);
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(/^Could not attach to your browser: it refused the connection \(.+\): Cancel was chosen in its pop-up, or remote debugging was turned off\. Ask the user to click Allow when your browser asks, then call browser_resume \(or this tool again\)\.$/);
      expect(refused.session.attaches).toBe(0);
      // A new request, a new pop-up.
      gate.allow();
      const r2 = (await c.callTool({ name: "browser_navigate", arguments: { url: `${origin}/account?retry` } }, undefined, { timeout: 60_000 })) as CallToolResult;
      expect(r2.isError, textOf(r2)).toBeFalsy();
      expect(gate.asks).toBe(2);
    } finally {
      await c.close();
      await refused.close();
      gate.close();
    }
  });

  it("lets the pop-up go when nobody answers within the hold, or when the client goes away", async () => {
    const gate = await allowGate();
    const ignored = createMcpServer({ config: { ...config(), connect: gate.dir }, attachWaitMs: 1_000, allowHoldMs: 3_000 });
    const c = await connectClient(ignored);
    try {
      const first = (await c.callTool({ name: "browser_navigate", arguments: { url: `${origin}/account` } })) as CallToolResult;
      // What is left of the hold, as a person reads it (a loaded runner may take a moment of it).
      expect(textOf(first)).toMatch(/it stays up for about \d s\./);
      // Past the hold: the request (and its pop-up) is gone; the next call raises a new one.
      expect(await until(() => gate.gone === 1, 5_000)).toBe(true);
      const second = (await c.callTool({ name: "browser_navigate", arguments: { url: `${origin}/account` } })) as CallToolResult;
      expect(textOf(second)).toMatch(/^NEEDS A PERSON: Your browser is showing an "Allow remote debugging\?" pop-up/);
      expect(gate.asks).toBe(2);
      // The client goes away while it waits: the request goes too, pop-up and all.
      await c.close();
      await ignored.close();
      expect(await until(() => gate.gone === 2, 5_000)).toBe(true);
      expect(ignored.session.attaches).toBe(0);
    } finally {
      await c.close().catch(() => undefined);
      gate.close();
    }
  });
});
