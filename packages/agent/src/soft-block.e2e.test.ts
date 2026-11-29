// Soft blocks end to end, with a scripted model against a real Chromium and tiny local pages: a page whose document
// loads but whose own data request the site's bot manager refuses (an Akamai-style "Access Denied" body), so its grid
// stays grey placeholders. The model is told so (not a setting), the hard block's one other route runs once, a page
// whose request is answered there clears, and a question asked on the refused page is sent back once.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { launch, type Browser, type Page } from "@pilotfish/browser";
import { Agent, type AgentOptions, type StepEvent } from "./index.js";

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

const done = (result = "ok"): Call[] => [{ name: "done", input: { success: true, result } }];

/** A CDN's "Access Denied" answer with its reference number, as a bot manager refuses a request (no vendor header). */
const ACCESS_DENIED = `<HTML><HEAD>\n<TITLE>Access Denied</TITLE>\n</HEAD><BODY>\n<H1>Access Denied</H1>\n\nYou don't have permission to access "http&#58;&#47;&#47;shop&#46;test&#47;listing&#45;svc&#47;v1&#47;products&#63;" on this server.<P>\nReference&#32;&#35;18&#46;2d351ab8&#46;1764400000&#46;5f3c2a1\n<P>https&#58;&#47;&#47;errors&#46;edgesuite&#46;net&#47;18&#46;2d351ab8&#46;1764400000&#46;5f3c2a1</P>\n</BODY>\n</HTML>\n`;

/** A results page that draws grey placeholder cards, then fills them from its own data request. */
const SEARCH = (api: string, extra = "") => `<!doctype html><html><head><title>Search results</title><style>
.grid{display:grid;grid-template-columns:repeat(3,160px);gap:12px}.sk{height:120px;background:#e5e5e5;border-radius:8px}.card{border:1px solid #ccc;padding:8px}
</style></head><body>
<header><a href="/">Home</a> <input type="search" aria-label="Search products" value="dal"> <button>Search</button></header>
<h1>Results for "dal"</h1>
<div id="grid" class="grid" aria-busy="true">${'<div class="sk"></div>'.repeat(6)}</div>
<script>
${extra}
fetch(${JSON.stringify(api)}).then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); }).then(function (items) {
  var g = document.getElementById("grid");
  g.removeAttribute("aria-busy");
  g.innerHTML = items.map(function (i) { return '<div class="card"><h3>' + i.name + '</h3><p>' + i.price + '</p><button>Add</button></div>'; }).join("");
}).catch(function () {});
</script></body></html>`;

describe.skipIf(!E2E)("soft blocks: a page's own data request refused (scripted model)", () => {
  let browser: Browser;
  let server: Server;
  let A = ""; // http://localhost:<port>: the task's site
  let B = ""; // http://127.0.0.1:<port>: another site
  const hits = new Map<string, number>();

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0]!;
      hits.set(path, (hits.get(path) ?? 0) + 1);
      const rerouted = /(^|;\s*)route=other/.test(req.headers.cookie ?? "");
      const send = (status: number, body: string, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
        res.end(body);
      };
      const json = (status: number, body: unknown) => send(status, JSON.stringify(body), { "content-type": "application/json" });
      switch (path) {
        case "/search":
          // Its product API is refused; its other data calls are answered (a signed-out session check answers 401).
          return send(200, SEARCH("/listing-svc/v1/products?q=dal", `fetch("/api/v1/session").catch(function () {}); fetch("/api/v1/banners").catch(function () {});`));
        case "/listing-svc/v1/products":
          return rerouted ? json(200, [{ name: "Toor dal 1 kg", price: "Rs 189" }, { name: "Moong dal 500 g", price: "Rs 96" }]) : send(403, ACCESS_DENIED);
        case "/api/v1/session":
          return json(401, { error: "not signed in" });
        case "/api/v1/banners":
          return json(200, [{ id: 1 }]);
        // Refusals that are no soft block: another site's (an ad network's CDN), a signed-out 401, a bare 403.
        case "/quiet":
          return send(200, SEARCH("/api/v1/items", `fetch(${JSON.stringify(B)} + "/tp").catch(function () {}); fetch("/api/v1/session").catch(function () {}); fetch("/api/v1/flags").catch(function () {});`));
        case "/api/v1/items":
          return json(200, [{ name: "Chana dal 1 kg", price: "Rs 120" }]);
        case "/api/v1/flags":
          return send(403, "Forbidden", { "content-type": "text/plain" });
        case "/tp":
          return send(403, ACCESS_DENIED, { server: "AkamaiGHost", "access-control-allow-origin": "*" });
        // A rate limit with no vendor's marks.
        case "/busy":
          return send(200, SEARCH("/api/v1/list"));
        case "/api/v1/list":
          return json(429, { error: "too many requests" });
        case "/":
          return send(200, `<!doctype html><title>Shop</title><h1>Shop</h1><a href="/search">Search dal</a>`);
        default:
          return send(404, "<h1>Not found</h1>");
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as AddressInfo).port;
    A = `http://localhost:${port}`;
    B = `http://127.0.0.1:${port}`;
    browser = await launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  /** A page in a context of its own (the route cookie stays in it), on `at`. */
  async function freshPage(at: string): Promise<{ page: Page; close: () => Promise<void> }> {
    const ctx = await browser.createContext();
    const page = await browser.newPage({ browserContextId: ctx });
    await page.navigate(at);
    return { page, close: async () => (await page.close().catch(() => undefined), await browser.disposeContext(ctx).catch(() => undefined)) };
  }

  const agentFor = (page: Page, client: Anthropic, extra: Partial<AgentOptions> = {}) =>
    new Agent(page, { client, model: "fake", policy: { check: () => ({ kind: "allow" }) }, contextEditing: false, fastSettle: true, awaitLoading: true, autoDismiss: true, interruptions: true, ...extra });

  const NOTE = /refused this page's own data request \(Akamai's bot protection answered HTTP 403 for \/listing-svc\/v1\/products\)/;

  it("a page whose product API the bot manager refuses: the model is told it is no setting, and one other route is tried once", async () => {
    const { page, close } = await freshPage(`${A}/`);
    const calls: string[] = [];
    const events: StepEvent[] = [];
    // The first turn opens the search (an action's evidence), the second waits on it (nothing new is said), then done.
    const { client, seen } = scripted([() => [{ name: "navigate", input: { url: `${A}/search` } }], () => [{ name: "wait", input: { seconds: 1 } }], () => done("refused")]);
    const r = await agentFor(page, client, {
      // The other route is refused too: the host reloads the page, and its product API is refused again.
      escalateChallenge: async (q) => (calls.push(`${q.category} ${q.vendor} ${q.attempt}`), await page.navigate(`${A}/search`), "rerouted"),
      onStep: (e) => events.push(e),
    }).run("Find the price of toor dal 1 kg.");
    expect(r.success).toBe(true);
    // Before: seen[1] showed the grey grid and nothing else; the model asked for a postal code.
    expect(seen[1]).toMatch(NOTE);
    expect(seen[1]).toContain("not a setting, location, address or filter the page needs");
    expect(seen[1]).toContain("It was loaded again on another route and refused again.");
    // Only the refused endpoint is named: the signed-out 401 and the answered call are not.
    expect(seen[1]).not.toMatch(/\/api\/v1\/session|\/api\/v1\/banners/);
    expect(calls).toEqual(["soft_block akamai 1"]);
    // Said once per page: the wait on the same page brings no second note.
    expect(seen[2]).not.toMatch(/refused this page's own data request/);
    expect(events.filter((e) => e.type === "interruption" && e.category === "soft_block").map((e) => (e as { handled: string; vendor?: string }).handled)).toEqual(["left_to_model"]);
    await close();
  });

  it("a start page whose product API is answered on the other route clears: the model reads the products", async () => {
    const { page, close } = await freshPage(`${A}/search`);
    const calls: string[] = [];
    const events: StepEvent[] = [];
    const { client, seen } = scripted([() => done("Toor dal 1 kg is Rs 189")]);
    const r = await agentFor(page, client, {
      escalateChallenge: async (q) => {
        calls.push(`${q.category} ${q.vendor}`);
        // The host reaches the site another way (here: the cookie the server reads as the other route) and reloads.
        await page.main.evaluate("document.cookie = 'route=other; path=/'");
        await page.navigate(`${A}/search`);
        return "rerouted";
      },
      onStep: (e) => events.push(e),
    }).run("Find the price of toor dal 1 kg.");
    expect(r.success).toBe(true);
    expect(calls).toEqual(["soft_block akamai"]);
    expect(seen[0]).toMatch(/refused this page's own data request at first \(Akamai's bot protection answered HTTP 403 for \/listing-svc\/v1\/products\); reached another way/);
    expect(seen[0]).toContain("Toor dal 1 kg");
    expect(events.find((e) => e.type === "interruption" && e.category === "soft_block")).toMatchObject({ handled: "auto_cleared", vendor: "akamai" });
    await close();
  });

  it("a question asked on the refused page is sent back once; asked again it reaches the person", async () => {
    const { page, close } = await freshPage(`${A}/search`);
    const asked: string[] = [];
    const pincode: Call[] = [{ name: "ask_user", input: { question: "The results need a delivery location. Which pincode should I deliver to?" } }];
    const { client, seen } = scripted([() => pincode, () => pincode, () => done("refused")]);
    const r = await agentFor(page, client, { askUser: async (q) => (asked.push(q), "110001"), sortQuestion: () => "person" }).run("Find the price of toor dal 1 kg.");
    expect(r.success).toBe(true);
    // No escalation wired here: the note alone.
    expect(seen[0]).toMatch(NOTE);
    expect(seen[1]).toMatch(/Not asked yet: .*refused this page's own data request.*not a setting, location or detail the person must give/);
    // Before: both questions reached the person.
    expect(asked).toHaveLength(1);
    await close();
  });

  it("refusals that are no soft block say nothing and escalate nothing: another site's, a signed-out 401, a bare 403", async () => {
    const { page, close } = await freshPage(`${A}/quiet`);
    const calls: string[] = [];
    const { client, seen } = scripted([() => done("Chana dal 1 kg is Rs 120")]);
    const r = await agentFor(page, client, { escalateChallenge: async (q) => (calls.push(q.category), "exhausted") }).run("Find the price of chana dal 1 kg.");
    expect(r.success).toBe(true);
    expect(hits.get("/tp")).toBeGreaterThan(0);
    expect(seen[0]).toContain("Chana dal 1 kg");
    expect(seen[0]).not.toMatch(/refused this page's own data request/);
    expect(calls).toEqual([]);
    await close();
  });

  it("a bare rate limit (429) on the page's data request is said, with no other route", async () => {
    const { page, close } = await freshPage(`${A}/busy`);
    const calls: string[] = [];
    const { client, seen } = scripted([() => done("rate limited")]);
    await agentFor(page, client, { escalateChallenge: async (q) => (calls.push(q.category), "rerouted") }).run("Find the price of toor dal 1 kg.");
    expect(seen[0]).toMatch(/refused this page's own data request \(HTTP 429, too many requests for \/api\/v1\/list\)/);
    expect(seen[0]).toContain("wait about 15 s, then reload once");
    expect(calls).toEqual([]);
    await close();
  });
});
