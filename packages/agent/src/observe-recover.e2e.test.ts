// Correct observations and the harness's own recovery from failed loads (29 Nov rebuild, rows 7 and 8), end to end with
// a scripted model against a real Chromium and tiny local pages: a slow link to another site, a late script redirect,
// a 503 that passes, one that does not, a blank page, a page the proxy forwarder answered, and a crashed renderer.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { launch, PROXY_ERROR_HEADER, type Browser, type Page } from "@pilotfish/browser";
import { Agent, type AgentOptions } from "./index.js";

const E2E = process.env.PILOTFISH_E2E === "1";

type Call = { name: string; input: Record<string, unknown> };
type Step = (seen: string) => Call[] | Promise<Call[]>;

/** A block's or message's text, flattened (tool results included). */
function flat(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: { type?: string; text?: string; content?: unknown }) => (b.type === "text" ? (b.text ?? "") : b.type === "tool_result" ? flat(b.content) : ""))
    .join("\n");
}

/** A model that answers each call with the next step's tool calls; `seen` is the text of each call's last user turn, as sent. */
function scripted(steps: Step[]): { client: Anthropic; seen: string[] } {
  const seen: string[] = [];
  let i = 0;
  const create = async (params: Anthropic.MessageCreateParams): Promise<Anthropic.Message> => {
    const last = [...params.messages].reverse().find((m) => m.role === "user");
    const text = flat(last?.content);
    seen.push(text);
    const calls = await (steps[i++] ?? (() => []))(text);
    const content = calls.map((c, k) => ({ type: "tool_use", id: `tu_${i}_${k}`, name: c.name, input: c.input })) as unknown as Anthropic.ContentBlock[];
    return {
      id: `msg_${i}`,
      type: "message",
      role: "assistant",
      model: "fake",
      content,
      stop_reason: content.length ? "tool_use" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as unknown as Anthropic.Message;
  };
  return { client: { messages: { create }, beta: { messages: { create } } } as unknown as Anthropic, seen };
}

/** The ref of the first element whose line carries `label`. */
function refOf(seen: string, label: string): string {
  const m = new RegExp(`\\[(e\\d+)\\]<[^\\n]*${label}`).exec(seen);
  if (!m) throw new Error(`no ref for ${label} in:\n${seen.slice(0, 3_000)}`);
  return m[1]!;
}

const done = (result = "ok"): Call[] => [{ name: "done", input: { success: true, result } }];

/** A self-signed certificate (openssl), or null when openssl is not on the PATH: what an exit that intercepts TLS shows. */
function selfSigned(): { key: Buffer; cert: Buffer } | null {
  const dir = mkdtempSync(join(tmpdir(), "pf-cert-"));
  const r = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1", "-subj", "/CN=localhost"], { stdio: "ignore" });
  if (r.status !== 0) return null;
  return { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) };
}

describe.skipIf(!E2E)("observations and recovery from failed loads (scripted model)", () => {
  let browser: Browser;
  let server: Server;
  let port = 0;
  let A = ""; // http://localhost:<port>
  let B = ""; // http://127.0.0.1:<port>: another site
  let secure: HttpsServer | undefined;
  let S = ""; // https://localhost:<port>, a certificate no authority signed (what an intercepting exit shows); "" without openssl
  const hits = new Map<string, number>();
  const hit = (path: string) => {
    const n = (hits.get(path) ?? 0) + 1;
    hits.set(path, n);
    return n;
  };
  const html = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0]!;
      const n = hit(path);
      const send = (status: number, body: string, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
        res.end(body);
      };
      switch (path) {
        case "/home":
          return send(
            200,
            html(
              "Home",
              `<h1>Home</h1>
<a href="${B}/slow">Partner page</a>
<a href="/redirecting">Go on</a>
<a href="/blank-once">Blank once</a>
<a href="/interstitial">Local offers</a>
<div role="button" id="noop">Does nothing</div>
<input id="q" aria-label="Search" placeholder="Search">
<p>${"Some text on the home page. ".repeat(20)}</p>`,
            ),
          );
        // Another site's page whose server takes 2.5 s to answer.
        case "/slow":
          return void setTimeout(() => send(200, html("Partner", `<h1>Partner page</h1><p>${"Partner content. ".repeat(30)}</p>`)), 2_500);
        // A page that moves on by script 1.5 s after it loaded.
        case "/redirecting":
          return send(200, html("Redirecting", `<h1>Redirecting soon</h1><a href="#stay">Stay here</a><p>${"This page moves you along shortly. ".repeat(12)}</p><script>setTimeout(function () { location.href = "/landed"; }, 1500);</script>`));
        // A page with a line of text and nothing to act on that sends you on by script 1.5 s after it loaded.
        case "/interstitial":
          return send(200, html("One moment", `<h1>One moment</h1><p>Getting the offers for your area.</p><script>setTimeout(function () { location.replace("/landed"); }, 1500);</script>`));
        case "/landed":
          return send(200, html("Landed", `<h1>Landed here</h1><p>${"The page the script went to. ".repeat(20)}</p>`));
        // A server error that passes on its own.
        case "/flaky":
          return n === 1 ? send(503, html("503", "<h1>Service Unavailable</h1>")) : send(200, html("Flaky", `<h1>Flaky page works</h1><p>${"Now it answers. ".repeat(20)}</p>`));
        // One that does not.
        case "/down":
          return send(503, html("503", "<h1>Service Unavailable</h1>"));
        // A page that comes back empty, then filled.
        case "/blank-once":
          return n === 1 ? send(200, "") : send(200, html("Filled", `<h1>Filled page</h1><p>${"It has content now. ".repeat(20)}</p>`));
        // The proxy forwarder's own error page (its marker header) the first time, then the site.
        case "/proxy-once":
          return n === 1 ? send(502, "pilotfish proxy: exit_unreachable\n", { "content-type": "text/plain", [PROXY_ERROR_HEADER]: "exit_unreachable" }) : send(200, html("Shop", `<h1>Through the new exit</h1><p>${"The site itself. ".repeat(20)}</p>`));
        // A bot check's interstitial served as a 503 (as some edges do): the check's handlers' page, never reloaded.
        case "/check":
          return send(503, html("Just a moment...", "<h1>shop.test</h1><p>Checking your browser before accessing shop.test.</p>"));
        // An optimistic "Add": the page sends a POST and never reads its answer.
        case "/shop":
          return send(
            200,
            html(
              "Shop",
              `<h1>Shop</h1><p id="row">Oat milk 1 L <button id="add" onclick="fetch('/api/add', { method: 'POST', body: '1' }); this.textContent = 'Added';">Add</button></p><a href="/cart">Cart</a><p>${"Fresh groceries. ".repeat(20)}</p>`,
            ),
          );
        case "/api/add":
          res.writeHead(200, { "content-type": "application/json" });
          return void res.end(JSON.stringify({ ok: true, items: 1 }));
        case "/cart":
          return send(200, html("Cart", `<h1>Your cart</h1><p>Oat milk 1 L</p><a href="/shop">Back to the shop</a><p>${"Cart text. ".repeat(20)}</p>`));
        default:
          return send(404, html("Not found", "<h1>Not found</h1>"));
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as AddressInfo).port;
    A = `http://localhost:${port}`;
    B = `http://127.0.0.1:${port}`;
    const tls = selfSigned();
    if (tls) {
      secure = createHttpsServer(tls, (req, res) => {
        hit(`tls:${(req.url ?? "/").split("?")[0]}`);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html("Account", `<h1>Your account page</h1><p>${"Signed-in content. ".repeat(20)}</p>`));
      });
      await new Promise<void>((r) => secure!.listen(0, "127.0.0.1", () => r()));
      S = `https://localhost:${(secure.address() as AddressInfo).port}`;
    }
    browser = await launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
    secure?.close();
  });

  async function freshPage(at = `${A}/home`): Promise<Page> {
    const page = await browser.newPage();
    await page.navigate(at);
    return page;
  }

  const agentFor = (page: Page, client: Anthropic, extra: Partial<AgentOptions> = {}) =>
    new Agent(page, { client, model: "fake", policy: { check: () => ({ kind: "allow" }) }, contextEditing: false, fastSettle: true, awaitLoading: true, autoDismiss: true, ...extra });

  it("a link to another site whose page takes 2.5 s: the model is told where it went, never 'no change'", async () => {
    const page = await freshPage();
    const { client, seen } = scripted([(s) => [{ name: "click", input: { ref: refOf(s, "Partner page") } }], () => done()]);
    const r = await agentFor(page, client).run("Open the partner page.");
    expect(r.success).toBe(true);
    expect(seen[1]).toContain(`EVIDENCE: navigated to ${B}/slow (HTTP 200)`);
    expect(seen[1]).not.toMatch(/no (observable )?change/);
    expect(seen[1]).toContain("Partner content.");
    await page.close();
  });

  it("a script redirect after the observation: the next model call is shown the page it went to", async () => {
    const page = await freshPage();
    const { client, seen } = scripted([
      (s) => [{ name: "click", input: { ref: refOf(s, "Go on") } }],
      // The model thinks for 2.2 s, and the page moves on by script meanwhile: its click on what it saw fails.
      async (s) => {
        const stay = refOf(s, "Stay here");
        await new Promise((r) => setTimeout(r, 2_200));
        return [{ name: "click", input: { ref: stay } }];
      },
      () => done(),
    ]);
    const r = await agentFor(page, client).run("Go on and read where you end up.");
    expect(r.success).toBe(true);
    expect(seen[1]).toContain(`EVIDENCE: navigated to ${A}/redirecting (HTTP 200)`);
    // Before: the third call had only the failed click and the model still believed it was on /redirecting.
    expect(seen[2]).toContain("The page loaded another document after your last look");
    expect(seen[2]).toContain(`${A}/landed`);
    expect(seen[2]).toContain("Landed here");
    await page.close();
  });

  it("a page with nothing to act on says so, and a wait on it is not cut short: the load it starts by script is seen", async () => {
    const page = await freshPage();
    const t0 = Date.now();
    // The wait ends once the page has moved. 2 s left the move half a second to spare, which a busy machine can use up.
    const { client, seen } = scripted([(s) => [{ name: "click", input: { ref: refOf(s, "Local offers") } }], () => [{ name: "wait", input: { seconds: 5 } }], () => done()]);
    const r = await agentFor(page, client).run("Open the local offers.");
    expect(r.success).toBe(true);
    // The interstitial is shown at once (nothing waited for in code), with the note.
    expect(seen[1]).toContain(`EVIDENCE: navigated to ${A}/interstitial (HTTP 200)`);
    expect(seen[1]).toContain("(This page has nothing to act on. If it is only a step on the way somewhere, wait, then look again.)");
    // Before: the wait was cut to 500 ms on an idle page ("Actions already wait for their own effects"), before the move.
    expect(seen[2]).not.toContain("waited only");
    expect(seen[2]).toContain(`EVIDENCE: navigated to ${A}/landed`);
    expect(seen[2]).toContain("Landed here");
    expect(Date.now() - t0).toBeLessThan(10_000);
    await page.close();
  });

  it("a 503 that passes: the harness loads the page again after a back-off and the model sees the page that loaded", async () => {
    hits.delete("/flaky");
    const page = await freshPage();
    const { client, seen } = scripted([() => [{ name: "navigate", input: { url: `${A}/flaky` } }], () => done()]);
    const t0 = Date.now();
    const r = await agentFor(page, client).run("Open the flaky page.");
    expect(r.success).toBe(true);
    expect(hits.get("/flaky")).toBe(2);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1_500);
    expect(seen[1]).toContain(`EVIDENCE: navigated to ${A}/flaky (HTTP 200)`);
    expect(seen[1]).toContain("The first load failed: the server answered 503");
    expect(seen[1]).toContain("Flaky page works");
    expect(seen[1]).not.toContain("Service Unavailable");
    await page.close();
  });

  it("a 503 that stays: reloaded twice (1.5 s, then 4 s), then one line with another route; a third identical load is refused", async () => {
    hits.delete("/down");
    const page = await freshPage();
    const { client, seen } = scripted([
      () => [{ name: "navigate", input: { url: `${A}/down` } }],
      () => [{ name: "navigate", input: { url: `${A}/down` } }],
      () => done("The status page is down."),
    ]);
    const r = await agentFor(page, client).run("Read the status page on localhost, or the same figures on figures.example.org.");
    expect(r.success).toBe(true);
    // The first load and the harness's two reloads: never a fourth from the model's own second try.
    expect(hits.get("/down")).toBe(3);
    expect(seen[1]).toContain("This page did not load: the server answered 503");
    expect(seen[1]).toContain("reloaded it 2 times (after 1.5 s, then 4 s)");
    expect(seen[1]).toContain("another site the task names (example.org)");
    expect(seen[2]).toContain("Not loaded again");
    await page.close();
  });

  it("a page that came back blank: loaded again, and the model sees it filled", async () => {
    hits.delete("/blank-once");
    const page = await freshPage();
    const { client, seen } = scripted([(s) => [{ name: "click", input: { ref: refOf(s, "Blank once") } }], () => done()]);
    const r = await agentFor(page, client).run("Open the blank-once page.");
    expect(r.success).toBe(true);
    expect(hits.get("/blank-once")).toBe(2);
    expect(seen[1]).toContain("The first load failed: the page came back blank");
    expect(seen[1]).toContain("Filled page");
    await page.close();
  });

  it("the proxy forwarder's own error page is the exit's: the route is switched, the page loaded again, the site not blamed", async () => {
    hits.delete("/proxy-once");
    const page = await freshPage();
    const routed: Array<{ site: string; what: string }> = [];
    const { client, seen } = scripted([() => [{ name: "navigate", input: { url: `${A}/proxy-once` } }], () => done()]);
    const r = await agentFor(page, client, {
      recoverRoute: async (f) => {
        routed.push({ site: f.site, what: f.what });
        return "a new exit IP";
      },
    }).run("Open the shop page.");
    expect(r.success).toBe(true);
    expect(routed).toEqual([{ site: "localhost", what: "the proxy's exit failed to reach the site (exit_unreachable)" }]);
    expect(hits.get("/proxy-once")).toBe(2);
    expect(seen[1]).toContain("switched to a new exit IP and loaded it again");
    expect(seen[1]).toContain("Through the new exit");
    await page.close();
  });

  // 9 Dec, live: a connector's compiled run (no fast settle) failed every call on one profile's sticky exit with
  // net::ERR_CERT_AUTHORITY_INVALID while the same site loaded on another exit; the navigate threw, nothing was retried.
  it("a certificate no authority signed, through the paid exit, is the exit's: a new route and the page loads; direct it stays the site's", async (ctx) => {
    if (!S) return ctx.skip();
    const port = new URL(S).port;
    // Direct (not through the exit): the site's own certificate, never another route; one line for the model.
    {
      const page = await freshPage();
      const routed: string[] = [];
      const { client, seen } = scripted([() => [{ name: "navigate", input: { url: `https://localhost:${port}/account` } }], () => done("The page's certificate is not valid.")]);
      await agentFor(page, client, {
        fastSettle: false,
        exitHost: () => false,
        recoverRoute: async (f) => {
          routed.push(f.what);
          return "a new exit IP";
        },
      }).run("Open the account page.");
      expect(routed).toEqual([]);
      expect(seen[1]).toContain("certificate or secure connection is not valid");
      expect(seen[1]).not.toContain("Your account page");
      await page.close();
    }
    // Through the exit, with and without the fast settle (a connector's compiled run has none). A host each: Chrome keeps
    // a certificate it was told to take for the host it took it on.
    for (const [fast, host] of [[false, "localhost"], [true, "127.0.0.1"]] as const) {
      const page = await freshPage();
      const routed: string[] = [];
      const { client, seen } = scripted([() => [{ name: "navigate", input: { url: `https://${host}:${port}/account` } }], () => done()]);
      const r = await agentFor(page, client, {
        fastSettle: fast,
        exitHost: (h) => h === host,
        // The new exit does not intercept: Chrome now takes the site's certificate.
        recoverRoute: async (f) => {
          routed.push(f.what);
          await page.session.send("Security.setIgnoreCertificateErrors", { ignore: true });
          return "a new exit IP";
        },
      }).run("Open the account page.");
      await page.session.send("Security.setIgnoreCertificateErrors", { ignore: false }).catch(() => undefined);
      expect(r.success).toBe(true);
      expect(routed).toEqual([expect.stringMatching(/the proxy's exit did not pass the site's certificate through \(net::ERR_CERT_(AUTHORITY|COMMON_NAME)_INVALID\)/)]);
      expect(seen[1]).toContain("switched to a new exit IP and loaded it again");
      expect(seen[1]).toContain("Your account page");
      await page.close();
    }
  });

  it("a POST whose answer the page never reads costs the click no settle time and leaves nothing pending on later pages", async () => {
    const page = await freshPage(`${A}/shop`);
    const took: number[] = [];
    const timed = (step: Step): Step => async (s) => {
      took.push(Date.now());
      return step(s);
    };
    let cart = "";
    const { client, seen } = scripted([
      timed((s) => {
        cart = refOf(s, ">Cart<");
        return [{ name: "click", input: { ref: refOf(s, ">Add<") } }];
      }),
      timed(() => [{ name: "click", input: { ref: cart } }]),
      timed(() => done()),
    ]);
    const r = await agentFor(page, client).run("Add oat milk, then open the cart.");
    expect(r.success).toBe(true);
    expect(seen[1]).toContain("POST /api/add → 200");
    expect(seen[2]).toContain(`EVIDENCE: navigated to ${A}/cart (HTTP 200)`);
    // Before: the Add click waited out its 6 s write deadline, and the next page counted the unread request as pending.
    expect(took[1]! - took[0]!).toBeLessThan(2_500);
    expect(took[2]! - took[1]!).toBeLessThan(2_500);
    expect(page.pendingData()).toBe(0);
    await page.close();
  });

  it("a bot check served as a 503 is not reloaded: it is the interruption handlers' page", async () => {
    hits.delete("/check");
    const page = await freshPage();
    const { client, seen } = scripted([() => [{ name: "navigate", input: { url: `${A}/check` } }], () => done()]);
    await agentFor(page, client).run("Open the shop.");
    expect(hits.get("/check")).toBe(1);
    expect(seen[1]).not.toContain("This page did not load");
    expect(seen[1]).toContain(`EVIDENCE: navigated to ${A}/check (HTTP 503)`);
    await page.close();
  });

  it("a renderer that crashed while the model thought is loaded again before the next model call", async () => {
    const page = await freshPage();
    let reported = false;
    const { client, seen } = scripted([
      async () => {
        // The renderer is killed, as an out-of-memory kill does: Chrome tells of it at once on every OS. (Page.crash, a
        // crash on a signal, is told only after its crash dump: 7-14 s later on Linux Chrome 158, past this wait on CI.)
        void page.session.send("Page.navigate", { url: "chrome://kill" }).catch(() => undefined);
        for (let i = 0; i < 100 && !page.crashed; i++) await new Promise((r) => setTimeout(r, 100));
        reported = !!page.crashed;
        // A call that does not touch the page (a tab that does not exist): the crash is met before the next model call.
        return [{ name: "switch_tab", input: { tab: "t9" } }];
      },
      () => done(),
    ]);
    const r = await agentFor(page, client).run("Look at the home page.");
    expect(reported, "the browser never reported the renderer's death").toBe(true);
    expect(r.success).toBe(true);
    expect(page.crashed).toBeNull();
    expect(seen[1]).toContain("The tab's renderer crashed");
    expect(seen[1]).toContain(`the harness loaded ${A}/home again (HTTP 200)`);
    expect(seen[1]).toContain("Some text on the home page.");
    // Recovered in place: the agent's own tab, never another one.
    expect(seen[1]).not.toContain("Another tab is current now");
    expect(page.url).toBe(`${A}/home`);
    await page.close();
  });

  it("a tab loaded again after an action failed for another reason is said, never reloaded silently", async () => {
    const page = await freshPage();
    let reported = false;
    const { client, seen } = scripted([
      async () => {
        void page.session.send("Page.navigate", { url: "chrome://kill" }).catch(() => undefined);
        for (let i = 0; i < 100 && !page.crashed; i++) await new Promise((r) => setTimeout(r, 100));
        reported = !!page.crashed;
        // A ref the page never had fails as "not found" before the page is touched; the tab is loaded again meanwhile.
        return [{ name: "click", input: { ref: "e999" } }];
      },
      () => done(),
    ]);
    const r = await agentFor(page, client).run("Look at the home page.");
    expect(reported, "the browser never reported the renderer's death").toBe(true);
    expect(r.success).toBe(true);
    expect(page.crashed).toBeNull();
    // Before: "click failed (not_found) … Take a fresh read_page", and nothing said the tab was loaded again.
    expect(seen[1]).toMatch(/click failed \(\w+\)/);
    expect(seen[1]).toContain("The tab's renderer crashed");
    expect(seen[1]).toContain(`the harness loaded ${A}/home again`);
    await page.close();
  });

  it("a click that does nothing still says no change, and a field says what it shows now", async () => {
    const page = await freshPage();
    let search = "";
    const { client, seen } = scripted([
      (s) => {
        search = refOf(s, 'placeholder="Search"');
        return [{ name: "click", input: { ref: refOf(s, "Does nothing") } }];
      },
      () => [{ name: "type", input: { ref: search, text: "lamp" } }],
      () => done(),
    ]);
    const r = await agentFor(page, client).run("Press the button, then search for lamp.");
    expect(r.success).toBe(true);
    expect(seen[1]).toContain("EVIDENCE: no change");
    expect(seen[2]).toMatch(/EVIDENCE: e\d+ now shows "lamp"/);
    await page.close();
  });
});
