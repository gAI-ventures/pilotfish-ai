// A site that works by place: the first search waits until the run has set the site's delivery address or location
// (`placeGate`, `AgentOptions.placeFirst`). Typing into the place's own field is never held back; a "Place:" note (or a
// page tool that sets it) lets searching through; twice held at most; no gate without `placeFirst`.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { launch, type Browser } from "@pilotfish/browser";
import { Agent } from "./index.js";

const E2E = process.env.PILOTFISH_E2E === "1";
type Turn = Array<{ name: string; input: Record<string, unknown> }>;

function lastSeen(params: Anthropic.MessageCreateParams): string {
  const m = [...params.messages].reverse().find((x) => x.role === "user");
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
  add(m?.content);
  return parts.join("\n");
}
function scripted(turns: Array<(seen: string, all: string) => Turn>): { client: Anthropic; seen: string[] } {
  const seen: string[] = [];
  let i = 0;
  let all = "";
  const create = async (params: Anthropic.MessageCreateParams): Promise<Anthropic.Message> => {
    const s = lastSeen(params);
    seen.push(s);
    all = `${s}\n${all}`;
    const turn = (turns[i++] ?? (() => [{ name: "done", input: { success: true, result: "ok" } }]))(s, all);
    const content = turn.map((t, k) => ({ type: "tool_use", id: `tu_${i}_${k}`, name: t.name, input: t.input }));
    return { id: `m${i}`, type: "message", role: "assistant", model: "fake", content, stop_reason: "tool_use", stop_sequence: null, stop_details: null, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as Anthropic.Message;
  };
  return { client: { messages: { create }, beta: { messages: { create } } } as unknown as Anthropic, seen };
}
const ref = (text: string, re: RegExp) => {
  const m = new RegExp(String.raw`\[((?:f\d+)?e\d+)\]<input[^\n]*${re.source}`).exec(text);
  if (!m) throw new Error(`no input for ${re} in ${text.slice(0, 1500)}`);
  return m[1]!;
};

const SHOP = `<!doctype html><html><head><meta charset="utf-8"><title>Corner Shop</title></head><body>
<header><span id="where">Delivering to: Puducherry</span>
<input id="area" aria-label="Search for area, street name" placeholder="Search for area, street name">
<input id="q" type="search" aria-label="Search for products" placeholder="Search for products"></header>
<main><h1>Groceries</h1><p id="out"></p></main>
<script>
  document.getElementById('area').addEventListener('change', (e) => { document.getElementById('where').textContent = 'Delivering to: ' + e.target.value; });
  document.getElementById('q').addEventListener('change', (e) => { document.getElementById('out').textContent = 'Results for ' + e.target.value + ' in ' + document.getElementById('where').textContent.replace('Delivering to: ', ''); });
</script></body></html>`;

describe.skipIf(!E2E)("a by-place site's first search waits for its place", () => {
  let browser: Browser;
  let server: Server;
  let origin: string;
  beforeAll(async () => {
    server = createServer((q, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      // A shop whose header draws "Delivery to" and the address apart, with the saved addresses listed under it, each
      // with its own "Deliver here".
      const u = new URL(q.url ?? "/", "http://x");
      // An account page listing the saved addresses by name, and a home page whose header shows the site's address in a
      // control of its own, with no "Delivery to" words.
      if (u.pathname === "/account")
        return void res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Quick Shop · Account</title></head><body><h1>Your saved addresses</h1>
<div><b>Home</b><p>12 Lake View Rd, Indiranagar</p></div><div><b>Cowork One</b><p>10th Floor, Amberpet, Sahakarnagar, Bengaluru</p></div><div><b>Cowork Hill</b><p>2nd Floor, Hill Rd, Hebbal</p></div></body></html>`);
      if (u.pathname === "/home3")
        return void res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Quick Shop</title></head><body>
<header><a href="/">Quick Shop</a> <button>Other ${u.searchParams.get("where") ?? ""}</button>
<input id="q" type="search" aria-label="Search for products" placeholder="Search for products"></header>
<p id="out"></p><script>document.getElementById('q').addEventListener('change', (e) => { document.getElementById('out').textContent = 'Results for ' + e.target.value; });</script></body></html>`);
      // Saved addresses listed by their names; the one picked is drawn in the header by its address alone.
      if (u.pathname === "/saved")
        return void res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Quick Shop</title></head><body>
<header><b>12 mins</b> <span>Delivery to</span> <span id="where">Select an address</span>
<input id="q" type="search" aria-label="Search for products" placeholder="Search for products"></header>
<section><h2>Your saved addresses</h2>
<button class="addr">Home 12 Lake View Rd, Indiranagar</button>
<button class="addr">Cowork One 4th floor, Hill Rd, Hebbal</button></section>
<p id="out"></p><script>
document.querySelectorAll('.addr').forEach((b) => b.addEventListener('click', () => { document.getElementById('where').textContent = b.textContent.replace(/^(Home|Cowork One) /, '') + ', Bengaluru'; }));
document.getElementById('q').addEventListener('change', (e) => { document.getElementById('out').textContent = 'Results for ' + e.target.value + ' to ' + document.getElementById('where').textContent; });
</script></body></html>`);
      if (u.pathname === "/drawn")
        return void res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Quick Shop</title></head><body>
<header><b>10 mins</b> <span>Delivery to</span> <span>${u.searchParams.get("where") ?? ""}</span>
<input id="q" type="search" aria-label="Search for products" placeholder="Search for products"></header>
<section><h2>Saved addresses</h2><ul><li>Asha Residency PG, Nagavara <button>Deliver here</button></li><li>Office, MG Road <button>Deliver here</button></li></ul></section>
<p id="out"></p><script>document.getElementById('q').addEventListener('change', (e) => { document.getElementById('out').textContent = 'Results for ' + e.target.value; });</script></body></html>`);
      res.end(SHOP);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  const run = async (placeFirst: boolean | undefined) => {
    const p = await browser.newPage();
    await p.navigate(origin + "/");
    const { client, seen } = scripted([
      // A search straight away, on the place the site picked.
      (s) => [{ name: "type", input: { ref: ref(s, /Search for products/), text: "dark chocolate", submit: true } }],
      // The place's own field is how it gets set: never held back.
      (_s, all) => [{ name: "type", input: { ref: ref(all, /Search for area/), text: "Koramangala, Bengaluru", submit: true } }],
      () => [{ name: "note", input: { text: "Place: Koramangala, Bengaluru (shown as Delivering to: Koramangala, Bengaluru)" } }],
      (_s, all) => [{ name: "type", input: { ref: ref(all, /Search for products/), text: "dark chocolate", submit: true } }],
      () => [{ name: "done", input: { success: true, result: "searched" } }],
    ]);
    await new Agent(p, { client, model: "fake", policy: { check: () => ({ kind: "allow" as const }) }, contextEditing: false, fastSettle: true, enableNotes: true, ...(placeFirst === undefined ? {} : { placeFirst: () => placeFirst }) }).run("add dark chocolate to my cart");
    const out = await p.main.evaluate<string>("document.getElementById('out').textContent");
    await p.close();
    return { seen, out };
  };

  it("held back until the place is set and noted, then searched in that place", async () => {
    const { seen, out } = await run(true);
    if (process.env["PLACE_DEBUG"]) console.log(seen.map((s, i) => `--- ${i}: ${s.slice(0, 700)}`).join(" ||| "));
    expect(seen[1]).toMatch(/Not yet: this site works by place/);
    expect(seen[2]).not.toMatch(/Not yet/);
    expect(out).toBe("Results for dark chocolate in Koramangala, Bengaluru");
  }, 60_000);

  it("no gate for a site not read as working by place (as before): the first search goes through in the site's own pick", async () => {
    for (const flag of [undefined, false]) {
      const { seen } = await run(flag);
      expect(seen[1]).not.toMatch(/Not yet: this site works by place/);
    }
  }, 90_000);

  it("a page whose delivery line names the run's place has it set, noted or not; the site's own pick or a saved-address list is not (28 Nov)", async () => {
    const searchOnce = async (where: string, placeName?: string) => {
      const p = await browser.newPage();
      await p.navigate(`${origin}/drawn?where=${encodeURIComponent(where)}`);
      const { client, seen } = scripted([(s) => [{ name: "type", input: { ref: ref(s, /Search for products/), text: "diet cola", submit: true } }], () => [{ name: "done", input: { success: true, result: "ok" } }]]);
      await new Agent(p, { client, model: "fake", policy: { check: () => ({ kind: "allow" as const }) }, contextEditing: false, fastSettle: true, enableNotes: true, placeFirst: () => true, ...(placeName ? { placeName: () => placeName } : {}) }).run("add diet cola to my cart");
      await p.close();
      return /Not yet: this site works by place/.test(seen[1] ?? "");
    };
    // Set by the run, said but never noted: searched (before, held back).
    expect(await searchOnce("asha residency co-living pg, 264, 60ft road, nagavara", "Asha Residency PG")).toBe(false);
    // The site's own pick, with the run's place only in the saved-address list: held back.
    expect(await searchOnce("Tirupati, Andhra Pradesh 517507", "Asha Residency PG")).toBe(true);
    // No place known for the run: held back, as before.
    expect(await searchOnce("asha residency co-living pg, nagavara")).toBe(true);
    // A place of common words only ("Home"): not told from others, held back.
    expect(await searchOnce("home, 22 main road", "Home")).toBe(true);
  }, 90_000);

  it("a saved address picked by the place's name, drawn in the header by its address alone, has the place set (1 Dec)", async () => {
    const pickThenSearch = async (pick: RegExp) => {
      const p = await browser.newPage();
      await p.navigate(`${origin}/saved`);
      const button = (s: string) => new RegExp(String.raw`\[((?:f\d+)?e\d+)\]<button[^>]*>${pick.source}`).exec(s)?.[1] ?? "e999";
      const { client, seen } = scripted([
        (s) => [{ name: "click", input: { ref: button(s) } }],
        (_s, all) => [{ name: "type", input: { ref: ref(all, /Search for products/), text: "diet cola", submit: true } }],
        () => [{ name: "done", input: { success: true, result: "ok" } }],
      ]);
      await new Agent(p, { client, model: "fake", policy: { check: () => ({ kind: "allow" as const }) }, contextEditing: false, fastSettle: true, enableNotes: true, placeFirst: () => true, placeName: () => "cowork one" }).run("add diet cola to my cart");
      const out = await p.main.evaluate<string>("document.getElementById('out').textContent");
      await p.close();
      return { held: /Not yet: this site works by place/.test(seen[2] ?? ""), out };
    };
    // The run's place picked by its name: the header's "4th floor, Hill Rd, Hebbal" shows it (before, held back).
    const picked = await pickThenSearch(/Cowork One/);
    expect(picked.held).toBe(false);
    expect(picked.out).toBe("Results for diet cola to 4th floor, Hill Rd, Hebbal, Bengaluru");
    // Another saved address picked: its words are no alias of the run's place, held back as before.
    expect((await pickThenSearch(/Home/)).held).toBe(true);
  }, 90_000);

  it("the site's own address control in its header, after a page listing the saved address under the place's name (1 Dec)", async () => {
    const viaAccount = async (where: string) => {
      const p = await browser.newPage();
      const home = `${origin}/home3?where=${encodeURIComponent(where)}`;
      await p.navigate(home);
      // As live: the run opens the account's saved addresses, then goes back to the home page and searches.
      const { client, seen } = scripted([
        () => [{ name: "navigate", input: { url: `${origin}/account` } }],
        () => [{ name: "navigate", input: { url: home } }],
        (s) => [{ name: "type", input: { ref: ref(s, /Search for products/), text: "diet cola", submit: true } }],
        () => [{ name: "done", input: { success: true, result: "ok" } }],
      ]);
      await new Agent(p, { client, model: "fake", policy: { check: () => ({ kind: "allow" as const }) }, contextEditing: false, fastSettle: true, enableNotes: true, placeFirst: () => true, placeName: () => "cowork one address" }).run("add diet cola to my cart");
      await p.close();
      return /Not yet: this site works by place/.test(seen[3] ?? "");
    };
    // The header shows the saved address's street and area: set (before, held back).
    expect(await viaAccount("10th Floor, Amberpet, Sahakarnagar, Bengaluru")).toBe(false);
    // The header shows another place: held back.
    expect(await viaAccount("2nd Floor, Hill Rd, Hebbal")).toBe(true);
  }, 90_000);

  it("held twice at most: a site whose place cannot be set never blocks the run", async () => {
    const p = await browser.newPage();
    await p.navigate(origin + "/");
    const search = (s: string, all: string): Turn => [{ name: "type", input: { ref: ref(`${s}\n${all}`, /Search for products/), text: "dark chocolate", submit: true } }];
    const { client, seen } = scripted([search, search, search, () => [{ name: "done", input: { success: true, result: "ok" } }]]);
    await new Agent(p, { client, model: "fake", policy: { check: () => ({ kind: "allow" as const }) }, contextEditing: false, fastSettle: true, enableNotes: true, placeFirst: () => true }).run("add dark chocolate to my cart");
    const held = seen.filter((s) => /Not yet: this site works by place/.test(s)).length;
    expect(held).toBe(2);
    expect(await p.main.evaluate<string>("document.getElementById('out').textContent")).toBe("Results for dark chocolate in Puducherry");
    await p.close();
  }, 60_000);
});
