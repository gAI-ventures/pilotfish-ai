// Before a browser is let go, the page's own writes reach its site: a save the page makes a moment after the click
// (a cart synced on a timer) and one it sends on the way out (sendBeacon on pagehide). Live, 6 Nov: an item added to
// a grocery delivery cart showed in the agent's cart and never reached the person's account. And only those are
// waited for (12 Dec): a page that keeps sending by itself, a request of the page already left, or a connection the
// site holds open held every close on such a site to both caps, 4.5 s, with nothing of the run's to send.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { launch, type Browser, type Page } from "./index.js";

const doc = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`;
// Data a page fetches with POST as it draws, for a few seconds after it loaded (each answered after 300 ms).
const CHATTER = doc(`<p>feed</p><script>for (const t of [200, 900, 1700, 2600]) setTimeout(() => fetch('/api/slow', { method: 'POST', body: 'x' }), t);</script>`);
// A connection the site holds open with POST (a long poll): never answered.
const HELD = doc(`<p>live</p><script>fetch('/api/hang', { method: 'POST', body: 'x' });</script>`);

const E2E = process.env.PILOTFISH_E2E === "1";

/** A click as a run makes it: input at the element's centre. */
async function clickById(p: Page, id: string): Promise<void> {
  const at = await p.main.evaluate<{ x: number; y: number }>(`(() => { const b = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  await p.clickAt(at);
}

const CART = `<!doctype html><html><head><meta charset="utf-8"><title>Cart</title></head><body>
<button id="add" onclick="setTimeout(() => fetch('/api/cart', { method: 'POST', body: 'milk' }), 1000)">Add</button>
<script>addEventListener('pagehide', () => navigator.sendBeacon('/api/cart-sync', 'milk'));</script>
</body></html>`;

(E2E ? describe : describe.skip)("leaving a page (e2e)", () => {
  let server: Server;
  let origin = "";
  let browser: Browser;
  const got: string[] = [];
  const held: ServerResponse[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? "";
      if (req.method === "POST") {
        req.resume();
        if (url === "/api/hang") {
          held.push(res);
          return;
        }
        req.on("end", () => {
          got.push(url);
          const answer = () => res.writeHead(204, url === "/api/cart" ? { "set-cookie": "cart=milk; Path=/" } : {}).end();
          if (url === "/api/slow") setTimeout(answer, 300);
          else answer();
        });
        return;
      }
      res.writeHead(200, { "content-type": "text/html" }).end(url === "/chatter" ? CHATTER : url === "/held" ? HELD : CART);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    for (const r of held) r.destroy();
    await browser?.close();
    server?.close();
  });

  it("flushWrites waits for a save made a moment after the click; leave sends what the page sends on the way out", async () => {
    const p = await browser.newPage();
    await p.navigate(`${origin}/cart`);
    await clickById(p, "add");
    // Nothing has gone yet: the page saves a second later.
    expect(got).toEqual([]);
    const f = await p.flushWrites({ quietMs: 1_500, timeoutMs: 5_000 });
    expect(f.pending).toBe(0);
    expect(got).toEqual(["/api/cart"]);
    await p.leave();
    await expect.poll(() => got, { timeout: 3_000 }).toEqual(["/api/cart", "/api/cart-sync"]);
    expect(p.url).toBe("about:blank");
    await p.close();
  }, 60_000);

  it("a save a moment after the click is waited for on a page long quiet, and the cookie it sets is there to save", async () => {
    got.length = 0;
    const p = await browser.newPage();
    await p.navigate(`${origin}/cart`);
    // The page loaded a while ago: nothing of its own on its way when the run clicks.
    await new Promise((r) => setTimeout(r, 3_500));
    await clickById(p, "add");
    const f = await p.flushWrites();
    expect(f.pending).toBe(0);
    expect(got).toEqual(["/api/cart"]);
    // What the profile save reads next: the save's answer set its cookie first.
    const { cookies } = await p.main.session.send("Network.getCookies");
    expect(cookies.map((c) => `${c.name}=${c.value}`)).toContain("cart=milk");
    await p.close();
  }, 60_000);

  it("a page that keeps sending by itself after it loaded is waited for only while a request is in flight", async () => {
    got.length = 0;
    const p = await browser.newPage();
    await p.navigate(`${origin}/chatter`);
    // The run read the page and finished at once: no input. Before, its requests every 0.7-0.9 s held this to the cap.
    const f = await p.flushWrites();
    expect(f.waitedMs).toBeLessThan(1_200);
    expect(f.ended).toBe("quiet");
    await p.close();
  }, 60_000);

  it("leave waits only for what the page sends on the way out, not a request of the page it left", async () => {
    const p = await browser.newPage();
    await p.navigate(`${origin}/held`);
    // The flush gave up with the page's request still on its way (here: the site never answers it).
    const f = await p.flushWrites({ timeoutMs: 300 });
    expect(f.pending).toBe(1);
    const t0 = Date.now();
    const l = await p.leave();
    expect(Date.now() - t0).toBeLessThan(800);
    expect(l?.ended).toBe("quiet");
    await p.close();
  }, 60_000);

  it("a write held with no answer past the long-poll age is a connection, not a save: not waited for", async () => {
    const p = await browser.newPage();
    await p.navigate(`${origin}/held`);
    for (const fr of p.frames()) fr.network.longPollMs = 1_000;
    await new Promise((r) => setTimeout(r, 1_300));
    const f = await p.flushWrites();
    expect(f).toMatchObject({ pending: 0, held: 1, ended: "quiet" });
    expect(f.waitedMs).toBeLessThan(500);
    await p.close();
  }, 60_000);

  it("leave on a blank page, or one already closed, does nothing and never throws", async () => {
    const p = await browser.newPage();
    await p.leave();
    await p.close();
    await p.leave();
  }, 30_000);
});
