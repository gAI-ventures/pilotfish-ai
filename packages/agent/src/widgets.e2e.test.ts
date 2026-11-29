// Widgets and interruptions on local pages (29 Nov, rebuild row 9 and row 10's collector and files), with direct
// actions and a model client that is never called: popups and covers, tabs a click opens by itself, a reload under a
// batch, autocomplete lists, native lists, keys, a choice the page already made, downloads, rows collected as objects.
// Each case names what the code before this change did.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { launch, type Browser, type Page } from "@pilotfish/browser";
import { Agent } from "./index.js";

/** The tab the agent works in now. */
const current = (a: Agent): Page => (a as unknown as { page: Page }).page;

const E2E = process.env.PILOTFISH_E2E === "1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const never = { messages: { create: async () => { throw new Error("no model in this test"); } }, beta: { messages: { create: async () => { throw new Error("no model in this test"); } } } } as unknown as Anthropic;
const allow = { check: () => ({ kind: "allow" as const }) };

/** The ref on a snapshot line (the line itself starts with its markers and ref) whose text matches. */
const refOf = (text: string, re: RegExp): string | null => {
  for (const line of text.split("\n")) {
    const m = /^\s*\*?(?:\|[A-Z]+\|)*\[((?:f\d+)?e\d+)\]/.exec(line);
    if (m && re.test(line)) return m[1]!;
  }
  return null;
};

const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0;font-family:sans-serif">${body}</body></html>`;

// A product page that brings a promo of plain fixed divs (an email field, a "Shop the sale" link, a close "✕" that is a
// bare span: no role, label or class) over the whole page, 300 ms after it loads, or with the visitor's first click.
const PROMO = (on: "load" | "click") => page(
  "Mug",
  `<main style="padding:24px"><h1>Ceramic Mug</h1><button id="blue">Blue</button> <button id="add">Add to cart</button><p id="msg"></p></main>
<script>
let shown = false, colour = '';
document.getElementById('blue').onclick = () => { colour = 'blue'; };
document.getElementById('add').onclick = async () => { await fetch('/add', { method: 'POST' }); document.getElementById('msg').textContent = 'Added ' + colour; };
const show = () => { if (shown) return; shown = true; setTimeout(() => {
  const w = document.createElement('div'); w.id = 'promo';
  w.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9;display:flex;align-items:center;justify-content:center';
  w.innerHTML = '<div style="background:#fff;padding:28px;width:340px;position:relative"><span id="x" style="position:absolute;top:8px;right:12px;cursor:pointer">✕</span><h2>Get 20% off your first order!</h2><input placeholder="Your email"> <button id="join">Join</button><p><a href="/sale">Shop the sale</a></p></div>';
  document.body.appendChild(w);
  document.getElementById('x').onclick = () => w.remove();
  document.getElementById('join').onclick = () => fetch('/join', { method: 'POST' });
}, ${on === "load" ? 300 : 0}); };
${on === "load" ? "show();" : "document.addEventListener('click', show, true);"}
</script>`,
);

// A button whose own mousedown draws a layer over it at once: the release lands on the layer, so the button gets no click.
const STEAL = page(
  "Steal",
  `<main style="padding:24px"><button id="go" style="width:200px;height:40px">Continue</button> <button id="opens" style="width:200px;height:40px">Choose size</button><p id="got"></p></main>
<script>
document.getElementById('go').addEventListener('mousedown', () => {
  const w = document.createElement('div'); w.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:9';
  w.innerHTML = '<div style="background:#fff;margin:80px auto;width:300px;padding:20px"><h2>Download our app</h2><button onclick="this.closest(\\'div\\').parentNode.remove()">Not now</button></div>';
  document.body.appendChild(w);
});
document.getElementById('go').addEventListener('click', () => { document.getElementById('got').textContent = 'continued'; });
document.getElementById('opens').addEventListener('click', () => {
  const d = document.createElement('div'); d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Pick a size');
  d.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:9';
  d.innerHTML = '<div style="background:#fff;margin:80px auto;width:300px;padding:20px"><label><input type="radio" name="s"> Small</label><label><input type="radio" name="s"> Large</label><button>Add item</button></div>';
  document.body.appendChild(d);
});
</script>`,
);

// A shop whose Add opens its own size sheet (a modal <dialog>, which Escape closes) over the page.
const SHEET = page(
  "Dish",
  `<main style="padding:24px"><h1>Paneer bowl</h1><button id="add" style="width:160px;height:40px">Add</button> <button id="more" style="width:160px;height:40px">More dishes</button></main>
<dialog id="d" aria-label="Customise your bowl" style="width:320px;height:260px"><h2>Customise your bowl</h2><label><input type="radio" name="sz" value="r"> Regular</label><label><input type="radio" name="sz" value="l"> Large</label><button id="ok">Add item</button></dialog>
<script>document.getElementById('add').onclick = () => document.getElementById('d').showModal();</script>`,
);

const SEARCH = (adOrigin: string) =>
  page(
    "Recipes",
    `<h1>Recipes</h1><form action="/results"><input name="q" aria-label="Search recipes"> <button>Search</button></form>
<button id="sso" style="margin-top:20px">Sign in</button>
<script>
let popped = false;
document.addEventListener('click', (e) => { if (popped || e.target.id === 'sso') return; popped = true; window.open(${JSON.stringify(`${adOrigin}/win`)}, '_blank'); }, true);
document.getElementById('sso').onclick = () => window.open(${JSON.stringify(`${adOrigin}/oauth/authorize?client=recipes`)}, 'signin', 'width=400,height=500');
</script>`,
  );

// A late consent banner: a link to a page that says it is loading for 1.2 s and draws a cookie dialog as it finishes.
const LATE_BANNER = page(
  "Deals",
  `<p id="l">Loading results…</p><main id="m"></main>
<script>setTimeout(() => {
  document.getElementById('l').remove();
  document.getElementById('m').innerHTML = '<h1>Deals</h1><p>Lamp $40</p>';
  const b = document.createElement('div'); b.id = 'cookie-banner'; b.setAttribute('role', 'dialog'); b.setAttribute('aria-label', 'Cookie consent');
  b.style.cssText = 'position:fixed;bottom:0;left:0;right:0;background:#eee;padding:12px';
  b.innerHTML = '<p>We use cookies.</p><button onclick="document.body.dataset.cookies=\\'yes\\';this.parentNode.remove()">Accept all</button><button onclick="document.body.dataset.cookies=\\'no\\';this.parentNode.remove()">Reject all</button>';
  document.body.appendChild(b);
}, 1100);</script>`,
);

// A filter that reloads the page a moment after it is set (the server answers the new page 2.5 s later), and a sort
// that builds its address from the page it is on.
const FILTERS = (q: string) =>
  page(
    "Results",
    `<h1>Results ${q || "(all)"}</h1><label><input type="checkbox" id="f" ${q.includes("f=1") ? "checked" : ""}> In stock</label>
<button id="sort">Sort by price</button>
<script>
document.getElementById('f').onchange = () => setTimeout(() => { location.href = '/filters?f=1'; }, 300);
document.getElementById('sort').onclick = () => { const u = new URL(location.href); u.searchParams.set('sort', 'price'); location.href = u.pathname + u.search; };
</script>`,
  );

// Autocomplete fields: a city list that commits only a picked suggestion, and a delivery-area list with one place in
// two towns.
const AUTOCOMPLETE = page(
  "Form",
  `<form id="f"><label for="city">City</label> <input id="city" role="combobox" aria-autocomplete="list" aria-controls="cl" autocomplete="off"><ul id="cl" role="listbox"></ul>
<label for="area">Delivery area</label> <input id="area" placeholder="Search for area" role="combobox" aria-autocomplete="list" aria-controls="al" autocomplete="off"><ul id="al" role="listbox"></ul>
<button id="send" type="button">Send</button></form>
<script>
const lists = { city: ['Springfield, Illinois', 'Springfield, Missouri', 'Spring Hill, Kansas'], area: ['Harbor Point, Riverside', 'Harbor Point, Lakeside', 'Harbor View, Riverside'] };
const picked = {};
for (const id of ['city', 'area']) {
  const input = document.getElementById(id), ul = document.getElementById(id === 'city' ? 'cl' : 'al');
  input.addEventListener('input', () => { picked[id] = ''; clearTimeout(input.t); input.t = setTimeout(() => {
    ul.innerHTML = '';
    for (const s of lists[id].filter((x) => x.toLowerCase().startsWith(input.value.toLowerCase().slice(0, 5)))) {
      const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = s;
      li.onclick = () => { input.value = s; picked[id] = s; ul.innerHTML = ''; };
      ul.appendChild(li);
    }
  }, 150); });
}
document.getElementById('send').onclick = () => fetch('/sent', { method: 'POST', body: JSON.stringify(picked) });
</script>`,
);

// A native list, and a suggestion box that reacts only to a typed character's key (as many do: modifier keys ignored).
const KEYS = page(
  "Keys",
  `<label for="size">Size</label> <select id="size"><option value="">Choose a size</option><option value="s">Small</option><option value="m">Medium (+$2)</option></select>
<label for="q">Product</label> <input id="q" autocomplete="off"><ul id="sug"></ul>
<script>
document.getElementById('q').addEventListener('keyup', (e) => { if (e.key.length !== 1) return; document.getElementById('sug').innerHTML = '<li>Suggestions for ' + document.getElementById('q').value + '</li>'; });
</script>`,
);

const CHECKOUT = page(
  "Checkout",
  `<h1>Checkout</h1><section><h2>Delivery address</h2><label><input type="radio" name="a" checked> Home, 12 Park Street</label><br><label><input type="radio" name="a"> Office, 4 Mill Road</label></section>
<section><h2>Order</h2><p>Lamp $40</p><button>Place order</button></section>`,
);

const FEED = page(
  "Feed",
  `<div id="feed"></div>
<script>
// A feed that keeps only the posts near the screen: it unloads what scrolled away.
const all = Array.from({ length: 30 }, (_, i) => ({ title: 'Post ' + (i + 1), score: 300 - i * 7 }));
const feed = document.getElementById('feed'); feed.style.height = (all.length * 120) + 'px'; feed.style.position = 'relative';
function draw() { const top = scrollY, first = Math.max(0, Math.floor(top / 120) - 2), last = Math.min(all.length, first + 12);
  feed.innerHTML = all.slice(first, last).map((p, k) => '<article style="position:absolute;top:' + ((first + k) * 120) + 'px;height:100px"><h3>' + p.title + '</h3><span class="s">' + p.score + '</span></article>').join(''); }
addEventListener('scroll', draw); draw();
</script>`,
);

describe.skipIf(!E2E)("widgets and interruptions (direct actions, no model)", () => {
  let browser: Browser;
  let server: Server;
  let origin: string;
  let other: string;
  const posts: Array<{ path: string; body: string }> = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (req.method === "POST") {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          posts.push({ path: url.pathname, body });
          res.writeHead(200, { "content-type": "application/json" });
          res.end("{}");
        });
        return;
      }
      const html = (s: string) => {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(s);
      };
      if (url.pathname === "/promo") return html(PROMO("load"));
      if (url.pathname === "/promo-click") return html(PROMO("click"));
      if (url.pathname === "/steal") return html(STEAL);
      if (url.pathname === "/sheet") return html(SHEET);
      if (url.pathname === "/search") return html(SEARCH(other));
      if (url.pathname === "/results") return html(page("Results", `<h1>Results for ${url.searchParams.get("q")}</h1><ol><li>Red Lentil Soup — 35 min</li></ol>`));
      if (url.pathname === "/win") return html(page("Congratulations!", "<h1>You've been selected!</h1>"));
      if (url.pathname === "/oauth/authorize") return html(page("Sign in", "<h1>Sign in to continue</h1>"));
      if (url.pathname === "/to-deals") return html(page("Home", `<a href="/deals">Today's deals</a>`));
      if (url.pathname === "/deals") return html(LATE_BANNER);
      if (url.pathname === "/filters") {
        const q = url.search.slice(1);
        if (q === "f=1") return void setTimeout(() => html(FILTERS(q)), 2_500);
        return html(FILTERS(q));
      }
      if (url.pathname === "/autocomplete") return html(AUTOCOMPLETE);
      if (url.pathname === "/keys") return html(KEYS);
      if (url.pathname === "/checkout") return html(CHECKOUT);
      if (url.pathname === "/feed") return html(FEED);
      if (url.pathname === "/files") return html(page("Files", `<a href="/report.txt">Monthly report</a>`));
      if (url.pathname === "/report.txt") {
        res.writeHead(200, { "content-type": "text/plain", "content-disposition": 'attachment; filename="report.txt"' });
        return res.end("Revenue in November: 4,210 units.\nReturns: 12.\n");
      }
      html(page("Home", "<h1>Home</h1>"));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as AddressInfo).port;
    origin = `http://127.0.0.1:${port}`;
    // Another site (localhost and 127.0.0.1 are two sites to the browser).
    other = `http://localhost:${port}`;
    browser = await launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  const agentOn = async (path: string, extra: Record<string, unknown> = {}) => {
    const p = await browser.newPage();
    const agent = new Agent(p, { client: never, model: "fake", policy: allow, contextEditing: false, fastSettle: true, autoDismiss: true, ...extra });
    const nav = await agent.act("navigate", { url: origin + path });
    return { p, agent, nav };
  };

  it("a promo with a field and a bare ✕ that covers the next click is closed by its ✕ (before: nothing closed it, the click failed)", async () => {
    posts.length = 0;
    const { p, agent, nav } = await agentOn("/promo");
    await sleep(600);
    const add = await agent.act("click", { ref: refOf(nav.text, />Add to cart/)! });
    expect(add.ok).toBe(true);
    expect(add.text).toMatch(/Auto-dismissed \(it covered the target\): popup closed with its close button/);
    expect(posts.map((x) => x.path)).toEqual(["/add"]);
    await p.close();
  }, 60_000);

  it("a promo that came up right after the model's own click is left to it: the covered click is refused, naming it, with its close control and the page (before: an error with no view)", async () => {
    posts.length = 0;
    const { p, agent, nav } = await agentOn("/promo-click");
    await agent.act("click", { ref: refOf(nav.text, />Blue/)! });
    await sleep(300);
    const add = await agent.act("click", { ref: refOf(nav.text, />Add to cart/)! });
    expect(add.ok).toBe(false);
    expect(add.text).toMatch(/is under the layer "Get 20% off your first order!" drawn over the page; nothing was clicked/);
    const close = /Its close control: \[(e\d+)\]/.exec(add.text)?.[1];
    expect(close).toBeTruthy();
    expect(add.text).toMatch(/\|COVERED\|\[e\d+\]<button[^\n]*>Add to cart/);
    expect((await agent.act("click", { ref: close! })).ok).toBe(true);
    expect((await agent.act("click", { ref: refOf(nav.text, />Add to cart/)! })).ok).toBe(true);
    expect(posts.map((x) => x.path)).toEqual(["/add"]);
    await p.close();
  }, 60_000);

  it("a layer drawn as the button is pressed takes the click: said, and not said for a layer the click itself opens (before: 'changed', nothing said)", async () => {
    const { p, agent, nav } = await agentOn("/steal");
    const go = await agent.act("click", { ref: refOf(nav.text, />Continue/)! });
    expect(go.ok).toBe(true);
    expect(go.text).toMatch(/The click did not reach e\d+: it is now covered by the layer "Download our app"/);
    expect(await p.main.evaluate<string>("document.getElementById('got').textContent")).toBe("");
    const p2 = await agentOn("/steal");
    const opens = await p2.agent.act("click", { ref: refOf(p2.nav.text, />Choose size/)! });
    expect(opens.ok).toBe(true);
    expect(opens.text).not.toMatch(/did not reach/);
    expect(opens.text).toMatch(/covered by the dialog "Pick a size"/);
    await p.close();
    await p2.p.close();
  }, 60_000);

  it("a sheet the model's own Add opened is never closed for it: a click under it is refused, naming it (before: Escape closed it and the click went on)", async () => {
    const { p, agent, nav } = await agentOn("/sheet");
    const add = await agent.act("click", { ref: refOf(nav.text, />Add</)! });
    expect(add.ok).toBe(true);
    const more = await agent.act("click", { ref: refOf(nav.text, />More dishes/)! });
    expect(more.ok).toBe(false);
    expect(more.text).toMatch(/is under the dialog "Customise your bowl"/);
    expect(more.text).toMatch(/your own earlier action/);
    // The page as it is now comes with the refusal, the sheet's options in it.
    expect(more.text).toMatch(/Regular/);
    expect(await p.main.evaluate<boolean>("document.getElementById('d').open")).toBe(true);
    await p.close();
  }, 60_000);

  it("a tab another site opens on a focusing click is closed and the run stays; a sign-in popup a button opens is followed (before: the ad tab was adopted)", async () => {
    const { p, agent, nav } = await agentOn("/search");
    const typed = await agent.act("type", { ref: refOf(nav.text, /Search recipes/)!, text: "lentil soup" });
    expect(typed.text).toMatch(/A tab of another site opened by itself during this action and was closed: http:\/\/localhost:\d+\/win/);
    expect(current(agent)).toBe(p);
    const search = await agent.act("click", { ref: refOf(nav.text, />Search</)! });
    expect(search.text).toMatch(/Red Lentil Soup/);
    expect(browser.allPages().some((x) => /\/win$/.test(x.url))).toBe(false);
    await agent.act("navigate", { url: origin + "/search" });
    const again = await agent.act("navigate", { url: origin + "/search" });
    const sso = await agent.act("click", { ref: refOf(again.text, />Sign in</)! });
    expect(sso.text).not.toMatch(/was closed/);
    expect(current(agent).url).toMatch(/\/oauth\/authorize/);
    await p.close();
  }, 60_000);

  it("a consent banner drawn while the page's loading line was waited for is answered (before: the dismiss pass ran before the wait)", async () => {
    const { p, agent, nav } = await agentOn("/to-deals", { awaitLoading: true, interruptions: false });
    const go = await agent.act("click", { ref: refOf(nav.text, /Today's deals/)! });
    expect(go.text).toMatch(/Auto-dismissed a popup that appeared: consent banner/);
    expect(await p.main.evaluate<string>("document.body.dataset.cookies")).toBe("no");
    await p.close();
  }, 60_000);

  it("a ref taken before a filter's reload is found again on the new page once it has loaded (a guard: the baseline's re-grounding and load-aware settle already hold it)", async () => {
    const { p, agent, nav } = await agentOn("/filters");
    await agent.act("click", { ref: refOf(nav.text, /type="checkbox"|checkbox/)! });
    // The model thinks a moment; meanwhile the filter starts reloading the page (its server answers 2.5 s later).
    await sleep(600);
    await agent.act("click", { ref: refOf(nav.text, />Sort by price/)! });
    for (let i = 0; i < 40 && !/sort=price/.test(p.url); i++) await sleep(100);
    expect(p.url).toMatch(/f=1/);
    expect(p.url).toMatch(/sort=price/);
    await p.close();
  }, 60_000);

  it("a fill picks the suggestion that holds its value from an autocomplete list (before: the typed text was left uncommitted)", async () => {
    posts.length = 0;
    const { p, agent, nav } = await agentOn("/autocomplete", { enableFill: true });
    const city = refOf(nav.text, /id="city"|aria-controls="cl"|City/)!;
    const f = await agent.act("fill", { fields: [{ ref: city, value: "Springfield, Missouri" }] });
    expect(f.ok).toBe(true);
    expect(f.text).toMatch(/picked "Springfield, Missouri" from its list/);
    await agent.act("click", { ref: refOf(nav.text, />Send/)! });
    for (let i = 0; i < 20 && !posts.length; i++) await sleep(100);
    expect(JSON.parse(posts[0]!.body).city).toBe("Springfield, Missouri");
    // A value several suggestions hold is not chosen for the model: it is named.
    const two = await agent.act("fill", { fields: [{ ref: city, value: "Springfield" }] });
    expect(two.text).toMatch(/Not picked: several suggestions (?:hold|match) "Springfield"/);
    await p.close();
  }, 60_000);

  it("a place list picks the suggestion in the run's place, and none when the place is not told apart (before: the first, another town)", async () => {
    const { p, agent, nav } = await agentOn("/autocomplete", { placeName: () => "Lakeside" });
    const area = refOf(nav.text, /Search for area/)!;
    const c = await agent.act("choose", { ref: area, value: "Harbor Point" });
    expect(c.text).toMatch(/Picked "Harbor Point, Lakeside"/);
    const p2 = await agentOn("/autocomplete");
    const c2 = await p2.agent.act("choose", { ref: refOf(p2.nav.text, /Search for area/)!, value: "Harbor Point" });
    expect(c2.text).toMatch(/Not picked: several suggestions match "Harbor Point" in different places/);
    expect(await p2.p.main.evaluate<string>("document.getElementById('area').value")).toBe("Harbor Point");
    await p.close();
    await p2.p.close();
  }, 60_000);

  it("a native list takes a typed value as its option, and the last typed character is a real key (before: nothing chosen, no suggestions)", async () => {
    const { p, agent, nav } = await agentOn("/keys");
    const size = await agent.act("type", { ref: refOf(nav.text, /<select/)!, text: "Medium" });
    expect(size.text).toMatch(/Selected: m/);
    expect(await p.main.evaluate<string>("document.getElementById('size').value")).toBe("m");
    await agent.act("type", { ref: refOf(nav.text, /id="q"|Product/)!, text: "lamp" });
    expect(await p.main.evaluate<string>("document.getElementById('sug').textContent")).toBe("Suggestions for lamp");
    await p.close();
  }, 60_000);

  it("a question about a choice the page already made is not asked (before: the person was asked, and an unanswered question pauses the run)", async () => {
    const asked: string[] = [];
    const { p, agent } = await agentOn("/checkout", { askUser: async (q: string) => (asked.push(q), "Home") });
    const r = await agent.act("ask_user", { question: "Which delivery address should I use?" });
    expect(r.text).toMatch(/Not asked: the page already has "Home, 12 Park Street" selected/);
    expect(asked).toEqual([]);
    const manual = await agentOn("/checkout", { askMode: "manual", askUser: async (q: string) => (asked.push(q), "Home") });
    await manual.agent.act("ask_user", { question: "Which delivery address should I use?" });
    expect(asked).toEqual(["Which delivery address should I use?"]);
    await p.close();
    await manual.p.close();
  }, 60_000);

  it("a download's text is read at once and kept for the check (before: only its name, read_file left to the model)", async () => {
    const { p, agent, nav } = await agentOn("/files");
    const r = await agent.act("click", { ref: refOf(nav.text, /Monthly report/)! });
    expect(r.text).toMatch(/Downloaded d1: "report.txt".*its text:/s);
    expect(r.text).toMatch(/Revenue in November: 4,210 units/);
    expect(agent.reads.some((x) => /4,210 units/.test(x.text) && /read_file d1/.test(x.how ?? ""))).toBe(true);
    await p.close();
  }, 60_000);

  it("rows collected as objects come back as a table written in code, every row once (before: JSON strings, one per line)", async () => {
    const { p, agent } = await agentOn("/feed", { enableQuery: true });
    const r = await agent.act("collect", { expression: "[...document.querySelectorAll('article')].map(a => ({ title: a.querySelector('h3').innerText, score: Number(a.querySelector('.s').innerText) }))", count: 30 });
    expect(r.text).toMatch(/^30 rows/);
    expect(r.text).toMatch(/\| title \| score \|\n\| --- \| --- \|\n\| Post 1 \| 300 \|/);
    expect(r.text).toMatch(/\| Post 30 \| 97 \|/);
    await p.close();
  }, 60_000);
});
