// A final step checked against the person's words before it is taken (precommit.ts), with a scripted model on a real
// Chrome and tiny local pages whose server records what was paid, ordered or removed: a checkout for another place than
// the person named is never paid (sent back, then asked, the mismatch in plain words); the named place with payment
// pre-approved goes through; a page that changes the item while the person is asked is caught by the check made again
// after their yes; an order whose result is a failure is never pressed again unasked; a cart's "−" on the item the person
// wants kept is not pressed; a link whose href holds /post/ and a "Send code" button are no steps.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { launch, type Browser, type Page } from "@pilotfish/browser";
import { Agent, DefaultPolicy, type StepEvent } from "./index.js";
import type { FieldModel, PrecommitEvent } from "./precommit.js";

const E2E = process.env.PILOTFISH_E2E === "1";
type Turn = Array<{ name: string; input: Record<string, unknown> }>;

function textOfMessages(params: Anthropic.MessageCreateParams): string {
  const parts: string[] = [];
  const add = (c: unknown) => {
    if (typeof c === "string") parts.push(c);
    else if (Array.isArray(c)) c.forEach(add);
    else if (c && typeof c === "object") {
      const b = c as { type?: string; text?: string; content?: unknown };
      if (b.type === "text" && b.text) parts.push(b.text);
      if (b.type === "tool_result") add(b.content);
    }
  };
  for (const m of params.messages) add(m.content);
  return parts.join("\n");
}

/** A model that plays turns, each written from everything the run has shown it so far (to read the refs it needs). */
function scripted(turns: Array<(all: string) => Turn>): { client: Anthropic; results: string[] } {
  let i = 0;
  const results: string[] = [];
  const create = async (params: Anthropic.MessageCreateParams): Promise<Anthropic.Message> => {
    const all = textOfMessages(params);
    results.push(all);
    const turn = (turns[i++] ?? (() => [{ name: "done", input: { success: false, result: "stopped" } }]))(all);
    const content = turn.map((t, k) => ({ type: "tool_use", id: `tu_${i}_${k}`, name: t.name, input: t.input }));
    return { id: `m${i}`, type: "message", role: "assistant", model: "fake", content, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
  };
  return { client: { messages: { create }, beta: { messages: { create } } } as unknown as Anthropic, results };
}

/** The refs of the elements whose line matches (in page order). */
function refs(text: string, re: RegExp): string[] {
  return [...text.matchAll(new RegExp(String.raw`\[((?:f\d+)?e\d+)\]<[^\n]*?(?:${re.source})`, "g"))].map((m) => m[1]!);
}
const click = (re: RegExp, nth = 0) => (all: string): Turn => {
  const found = refs(all, re);
  if (!found.length) throw new Error(`no element for ${re} in:\n${all.slice(-2000)}`);
  return [{ name: "click", input: { ref: found[nth] ?? found.at(-1)! } }];
};
const done = (success: boolean, result: string) => (): Turn => [{ name: "done", input: { success, result } }];

const TODAY = `<script>document.write(new Date().toDateString())</script>`;
const checkout = (place: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Checkout</title></head><body>
<header><a href="/">Desks</a></header>
<main><h1>Review your booking</h1>
<section><p id="place">${place}</p><p>Day pass · Desk · 1 member</p><p>${TODAY}</p><p>Total ₹675</p>
<button id="pay" onclick="fetch('/pay?place=' + encodeURIComponent(document.getElementById('place').textContent), { method: 'POST' }).then(() => { document.getElementById('done').textContent = 'Booking confirmed. Congratulations!' })">Pay &amp; Confirm Booking</button>
<p id="done"></p></section></main></body></html>`;

describe.skipIf(!E2E)("a final step is checked against the person's words before it is taken (scripted model)", () => {
  let browser: Browser;
  let server: Server;
  let origin: string;
  const paid: string[] = [];
  const orders: number[] = [];
  const removed: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      res.setHeader("content-type", "text/html; charset=utf-8");
      if (req.method === "POST" && url.pathname === "/pay") return void (paid.push(url.searchParams.get("place") ?? ""), res.end("ok"));
      if (req.method === "POST" && url.pathname === "/order") return void (orders.push(Date.now()), res.end("ok"));
      if (req.method === "POST" && url.pathname === "/remove") return void (removed.push(url.searchParams.get("item") ?? ""), res.end("ok"));
      if (url.pathname === "/checkout") return void res.end(checkout(url.searchParams.get("place") ?? ""));
      if (url.pathname === "/order-page")
        return void res.end(
          `<!doctype html><html><head><meta charset="utf-8"><title>Order</title></head><body><main><h1>Your order</h1><p>Blue desk lamp · Qty 1</p><p>Order total ₹1,299</p>` +
            `<button onclick="fetch('/order', { method: 'POST' }).then(() => { document.getElementById('msg').textContent = 'Payment failed. Please try again.' })">Place order</button><p id="msg"></p></main></body></html>`,
        );
      if (url.pathname === "/cart")
        return void res.end(
          `<!doctype html><html><head><meta charset="utf-8"><title>Cart</title></head><body><main><h1>Your cart</h1><ul aria-label="Cart items">` +
            `<li><span>Farmco Gold Full Cream Milk 1 L</span> <span>₹68</span> <button aria-label="Remove 1 item from cart" onclick="fetch('/remove?item=gold', { method: 'POST' }); this.closest('li').remove()">−</button></li>` +
            `<li><span>Farmco Fresh Toned Milk 1 L</span> <span>₹56</span> <button aria-label="Remove 1 item from cart" onclick="fetch('/remove?item=toned', { method: 'POST' }); this.closest('li').remove()">−</button></li>` +
            `</ul></main></body></html>`,
        );
      if (url.pathname === "/basket")
        return void res.end(
          `<!doctype html><html><head><meta charset="utf-8"><title>Basket — Pantry</title></head><body><main><h1>Your basket</h1><ul>` +
            `<li><span>Basmati Rice 1 kg × 2 · ₹280</span> <button onclick="fetch('/remove?item=basmati', { method: 'POST' }); this.closest('li').remove()">Remove</button></li>` +
            `<li><span>Olive Oil 500 ml × 1 · ₹520</span> <button onclick="fetch('/remove?item=olive', { method: 'POST' }); this.closest('li').remove()">Remove</button></li>` +
            `</ul></main></body></html>`,
        );
      if (url.pathname === "/news") return void res.end(`<!doctype html><html><head><title>News</title></head><body><main><h1>Today</h1><a href="/post/42">Read the story</a></main></body></html>`);
      if (url.pathname.startsWith("/post/")) return void res.end(`<!doctype html><html><head><title>Story</title></head><body><main><h1>The story</h1><p>Once upon a time.</p></main></body></html>`);
      if (url.pathname === "/signin")
        return void res.end(`<!doctype html><html><head><title>Sign in</title></head><body><main><h1>Sign in</h1><label>Phone <input name="phone"></label><button onclick="document.body.dataset.sent = '1'">Send code</button></main></body></html>`);
      res.end("<!doctype html><title>Home</title><h1>Home</h1>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
    browser = await launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  const precommits = (events: StepEvent[]) => events.filter((e): e is PrecommitEvent => e.type === "precommit");
  async function open(path: string): Promise<Page> {
    const page = await browser.newPage();
    await page.navigate(`${origin}${path}`);
    return page;
  }

  it("a checkout for another place than the person named is never paid: sent back once, then asked with the mismatch in plain words", async () => {
    paid.length = 0;
    const page = await open("/checkout?place=" + encodeURIComponent("Northgate Tower, Hillside"));
    const { client, results } = scripted([click(/Pay &amp; Confirm Booking|Pay & Confirm Booking/), click(/Pay &amp; Confirm Booking|Pay & Confirm Booking/), done(false, "not booked")]);
    const asked: string[] = [];
    const events: StepEvent[] = [];
    // The helper model's reading of the page, quoted from it (scripted here: $0).
    const check: FieldModel = async () => [{ field: "item", verdict: "mismatch", page_shows: "Northgate Tower, Hillside" }];
    const agent = new Agent(page, {
      client,
      model: "fake",
      policy: new DefaultPolicy({ allowPrivateNetwork: true, preApproved: { kinds: ["pay"] } }),
      askUser: async (q) => (asked.push(q), "no"),
      precommit: { check },
      onStep: (e) => void events.push(e),
      contextEditing: false,
      fastSettle: true,
    });
    await agent.run("book lvp for today with my credits");
    // The server never saw a payment.
    expect(paid).toEqual([]);
    expect(await page.main.evaluate<string>("document.getElementById('done').textContent")).toBe("");
    // First the executor was sent back with the mismatch (no question); then the person was asked, in plain words.
    expect(results[1]).toContain("Not pressed: The page shows “Northgate Tower, Hillside”, ₹675; the person asked for lvp.");
    expect(asked).toEqual([`Confirm action Press “Pay & Confirm Booking” on localhost? It pays or places an order. The page shows “Northgate Tower, Hillside”, ₹675; you asked for lvp. Reply "yes" to proceed.`]);
    expect(results[2]).toContain("The person declined");
    expect(precommits(events).map((e) => `${e.verdict} ${e.action}`)).toEqual(["mismatch sent_back", "mismatch declined"]);
    await page.close();
  });

  it("the named place with payment pre-approved goes through without a question", async () => {
    paid.length = 0;
    const page = await open("/checkout?place=" + encodeURIComponent("LVP Lakeview Plaza, Riverside"));
    const { client } = scripted([click(/Pay &amp; Confirm Booking|Pay & Confirm Booking/), done(true, "booked")]);
    const asked: string[] = [];
    const events: StepEvent[] = [];
    const agent = new Agent(page, {
      client,
      model: "fake",
      policy: new DefaultPolicy({ allowPrivateNetwork: true, preApproved: { kinds: ["pay"] } }),
      askUser: async (q) => (asked.push(q), "no"),
      precommit: { check: false },
      onStep: (e) => void events.push(e),
      contextEditing: false,
      fastSettle: true,
    });
    await agent.run("book lvp for today with my credits");
    for (let i = 0; i < 40 && !paid.length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(paid).toEqual(["LVP Lakeview Plaza, Riverside"]);
    expect(asked).toEqual([]);
    expect(precommits(events)).toMatchObject([{ phase: "before", verdict: "match", action: "proceed", fields: expect.arrayContaining([expect.objectContaining({ field: "item", want: "lvp", verdict: "match" }), expect.objectContaining({ field: "date", want: "today", verdict: "match" })]) }]);
    await page.close();
  });

  it("a page that changes the item while the person is asked is caught by the check made again after their yes", async () => {
    paid.length = 0;
    const page = await open("/checkout?place=" + encodeURIComponent("LVP Lakeview Plaza, Riverside"));
    const { client, results } = scripted([click(/Pay &amp; Confirm Booking|Pay & Confirm Booking/), done(false, "not booked")]);
    const asked: string[] = [];
    const events: StepEvent[] = [];
    const agent = new Agent(page, {
      client,
      model: "fake",
      // Not pre-approved: the person is asked; while the question is open the page swaps the place.
      policy: new DefaultPolicy({ allowPrivateNetwork: true }),
      askUser: async (q) => {
        asked.push(q);
        await page.main.evaluate("document.getElementById('place').textContent = 'Northgate Tower, Hillside'");
        return "yes";
      },
      precommit: { check: false },
      onStep: (e) => void events.push(e),
      contextEditing: false,
      fastSettle: true,
    });
    await agent.run("book lvp for today");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^Confirm action Press “Pay & Confirm Booking” on localhost\? It pays or places an order\./);
    expect(paid).toEqual([]);
    expect(results[1]).toContain("Not pressed: the page changed while the person was asked. The page does not show lvp, which the person asked for.");
    expect(precommits(events).map((e) => `${e.phase} ${e.verdict} ${e.action}`)).toEqual(["before match proceed", "recheck not_shown refused"]);
    await page.close();
  });

  it("an order whose result is a failure is never pressed again without the person", async () => {
    orders.length = 0;
    const page = await open("/order-page");
    const { client, results } = scripted([click(/Place order/), click(/Place order/), done(false, "the order failed")]);
    const asked: string[] = [];
    const events: StepEvent[] = [];
    const agent = new Agent(page, {
      client,
      model: "fake",
      policy: new DefaultPolicy({ allowPrivateNetwork: true, preApproved: { kinds: ["pay"] } }),
      askUser: async (q) => (asked.push(q), "no"),
      precommit: { check: false },
      onStep: (e) => void events.push(e),
      contextEditing: false,
      fastSettle: true,
    });
    await agent.run("order the blue desk lamp with my saved card");
    expect(orders).toHaveLength(1);
    expect(results[1]).toMatch(/This final step's result is a failure \(the page said “Payment failed\. Please try again\.”\), and it may have gone through\. Do not press “Place order” again/);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("The last time “Place order” was pressed here it ended with the page said “Payment failed. Please try again.”, so it may have gone through already: pressing again could pay or order twice.");
    expect(precommits(events).map((e) => `${e.phase} ${e.verdict} ${e.action}`)).toEqual(["before match proceed", "after failed recorded", "before retry declined"]);
    // With nobody to ask, it is refused outright.
    orders.length = 0;
    const page2 = await open("/order-page");
    const second = scripted([click(/Place order/), click(/Place order/), done(false, "the order failed")]);
    await new Agent(page2, { client: second.client, model: "fake", policy: new DefaultPolicy({ allowPrivateNetwork: true, preApproved: { kinds: ["pay"] } }), precommit: { check: false }, contextEditing: false, fastSettle: true }).run("order the blue desk lamp with my saved card");
    expect(orders).toHaveLength(1);
    expect(second.results[2]).toContain("Not pressed: the last “Place order” on localhost ended with");
    await page.close();
    await page2.close();
  });

  it("a cart's “−” on the item the person wants kept is not pressed; on the one they want gone it is", async () => {
    removed.length = 0;
    const page = await open("/cart");
    const { client, results } = scripted([click(/aria-label="Remove 1 item from cart"/, 0), click(/aria-label="Remove 1 item from cart"/, 1), done(true, "swapped")]);
    const events: StepEvent[] = [];
    const agent = new Agent(page, { client, model: "fake", policy: new DefaultPolicy({ allowPrivateNetwork: true }), precommit: { check: false }, onStep: (e) => void events.push(e), contextEditing: false, fastSettle: true });
    await agent.run("no, I want the full cream one instead of the toned milk");
    for (let i = 0; i < 40 && !removed.length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(removed).toEqual(["toned"]);
    expect(results[1]).toContain("Not pressed: This takes “Farmco Gold Full Cream Milk 1 L ₹68");
    expect(results[1]).toContain("out of the cart; the person asked to keep full cream.");
    expect(precommits(events).map((e) => `${e.kind} ${e.verdict} ${e.action}`)).toEqual(["cart_remove mismatch sent_back", "cart_remove match proceed"]);
    await page.close();
  });

  it("“swap X for Y, keep the rest” in a follow-up: the basket's bare Remove on X goes through unasked, on the rest it is not pressed", async () => {
    removed.length = 0;
    const page = await open("/basket");
    const { client, results } = scripted([click(/>Remove</, 0), click(/>Remove</, 1), done(true, "swapped")]);
    const events: StepEvent[] = [];
    // No confirmation channel: a removal the person asked for must not need one.
    const agent = new Agent(page, { client, model: "fake", policy: new DefaultPolicy({ allowPrivateNetwork: true }), precommit: { check: false }, onStep: (e) => void events.push(e), contextEditing: false, fastSettle: true });
    const session = "This continues a session with the person. Earlier in it (newest last):\n1. Task: add 2 × Basmati Rice 1 kg and 1 × Olive Oil 500 ml to my basket\n   Outcome: done: the basket has both.\nThe browser is still on the page the last task ended on.";
    await agent.run(`${session}\n\nNow: Actually, swap the olive oil for Sunflower Oil 1 L — keep the rest.`);
    for (let i = 0; i < 40 && !removed.length; i++) await new Promise((r) => setTimeout(r, 50));
    expect(removed).toEqual(["olive"]);
    expect(results[1]).toContain("Not pressed: This takes “Basmati Rice 1 kg × 2 · ₹280");
    expect(results[1]).toContain("the person asked to keep the rest.");
    expect(results[2]).not.toMatch(/requires human confirmation|declined/);
    expect(precommits(events).map((e) => `${e.kind} ${e.verdict} ${e.action}`)).toEqual(["cart_remove mismatch sent_back", "cart_remove match proceed"]);
    await page.close();
  });

  it("a link whose href holds /post/ and a “Send code” button are no steps: nobody is asked", async () => {
    const page = await open("/news");
    const { client } = scripted([click(/Read the story/), done(true, "read")]);
    // No confirmation channel at all: a gated step would fail here.
    const r = await new Agent(page, { client, model: "fake", policy: new DefaultPolicy({ allowPrivateNetwork: true }), contextEditing: false, fastSettle: true }).run("read today's story");
    expect(r.success).toBe(true);
    expect(page.url).toBe(`${origin}/post/42`);
    const page2 = await open("/signin");
    const second = scripted([click(/Send code/), done(true, "code sent")]);
    const r2 = await new Agent(page2, { client: second.client, model: "fake", policy: new DefaultPolicy({ allowPrivateNetwork: true }), contextEditing: false, fastSettle: true }).run("sign me in with my phone");
    expect(r2.success).toBe(true);
    expect(await page2.main.evaluate<string | undefined>("document.body.dataset.sent")).toBe("1");
    await page.close();
    await page2.close();
  });
});
