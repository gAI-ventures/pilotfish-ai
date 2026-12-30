// Filling a form whose checkbox, radio or switch the page draws itself (30 Dec, live): the ref is the row drawn for the
// hidden input, which says no state of its own, so a box just ticked was reported "is unchecked" and the form was not
// sent; one already ticked read as not ticked too, and the click unticked it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { launch, type Browser, type Page } from "@pilotfish/browser";
import { Agent } from "./index.js";
import { TOGGLE_STATE, type ToggleState } from "./toggle-state.js";

const E2E = process.env.PILOTFISH_E2E === "1";
const HIDE = "position:absolute;opacity:0;width:0;height:0";
const BOX = `<span style="display:inline-block;width:16px;height:16px;border:1px solid"></span>`;
const native = (type: string, on: boolean, style = HIDE) => `<input type="${type}" id="t" style="${style}"${on ? " checked" : ""}>`;
/** A toggle that says its own state; an input in it is not kept in step. */
const own = (role: string, on: boolean, click: string, inner = "") => `<div id="t" role="${role}" tabindex="0" aria-checked="${on}" aria-label="Send me news" style="width:40px;height:20px;background:#ccc" onclick="this.setAttribute('aria-checked', ${click})">${inner}</div>`;
const FLIP = "this.getAttribute('aria-checked') !== 'true'";
/** A row that is no label turns its own input, as the page's script does. */
const row = (type: string, on: boolean) => `<div onclick="const t = document.getElementById('t'); t.checked = t.type === 'radio' || !t.checked">${native(type, on)}${BOX} Send me news</div>`;

interface Layout { html: (on: boolean) => string; radio?: true; /** Already right before 30 Dec. */ plain?: true }
const LAYOUTS: Record<string, Layout> = {
  "a checkbox in its label": { html: (on) => `<label>${native("checkbox", on)}${BOX} Send me news</label>` },
  "a radio in its label": { html: (on) => `<label>${native("radio", on)}${BOX} Send me news</label>`, radio: true },
  "a checkbox beside its label": { html: (on) => `${native("checkbox", on)}<label for="t">Send me news</label>` },
  "a radio beside its label": { html: (on) => `${native("radio", on)}<label for="t">Send me news</label>`, radio: true },
  "a checkbox in a row with no label": { html: (on) => row("checkbox", on) },
  "a radio in a row with no label": { html: (on) => row("radio", on), radio: true },
  "a box in a label whose middle is a link": { html: (on) => `<label>${native("checkbox", on)}${BOX} Send me <a href="#news">the weekly news and every offer we have</a> now</label>` },
  "a checkbox the page does not hide": { html: (on) => `<label>${native("checkbox", on, "")} Send me news</label>`, plain: true },
  "a radio the page does not hide": { html: (on) => `<label>${native("radio", on, "")} Send me news</label>`, radio: true, plain: true },
  "a switch with no input": { html: (on) => own("switch", on, FLIP), plain: true },
  "a switch whose input says the opposite": { html: (on) => own("switch", on, FLIP, `<input type="checkbox" hidden${on ? "" : " checked"}>`), plain: true },
  "a radio with no input": { html: (on) => own("radio", on, "true"), radio: true },
};
// The input is in a closed shadow root: the page's scripts, and so the read, cannot see whether it is on.
const CLOSED = `<label style="display:inline-block;width:400px;text-align:center"><x-tick style="float:left"></x-tick>Send me news</label><script>
  const x = document.querySelector('x-tick'), root = x.attachShadow({ mode: 'closed' });
  root.innerHTML = '<input type="checkbox" style="${HIDE}">${BOX}';
  x.parentElement.addEventListener('click', () => { const i = root.querySelector('input'); i.checked = !i.checked; count('clicks'); });
</script>`;

const form = (toggle: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Join</title></head><body><h1>Join</h1>
<script>const count = (k) => { document.body.dataset[k] = Number(document.body.dataset[k] || 0) + 1; };</script>
<form onsubmit="event.preventDefault(); count('sent')"><input aria-label="Name" name="who"> ${toggle} <button>Create account</button></form></body></html>`;
const ON = "(() => { const t = document.getElementById('t'); return t.localName === 'input' ? t.checked : t.getAttribute('aria-checked') === 'true'; })()";

describe.skipIf(!E2E)("filling a form with a toggle the page draws itself (e2e)", () => {
  let browser: Browser;
  let server: Server;
  let origin: string;
  let page: Page;
  let agent: Agent;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const layout = LAYOUTS[url.searchParams.get("layout") ?? ""];
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(form(layout ? layout.html(url.searchParams.get("on") === "true") : CLOSED));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await launch({ headless: true });
    page = await browser.newPage();
    agent = new Agent(page, { client: {} as Anthropic, model: "none", policy: { check: () => ({ kind: "allow" as const }) }, enableFill: true, fastSettle: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  const open = async (query: string) => {
    const { text } = await agent.act("navigate", { url: `${origin}/?${query}` });
    const ref = (re: RegExp) => /\[(e\d+)\]/.exec(text.split("\n").find((l) => /^\s*\*?\[e\d+\]/.test(l) && re.test(l)) ?? "")?.[1] ?? "";
    const refs = { name: ref(/name="who"/), toggle: ref(/"(checkbox|radio|switch)"/), submit: ref(/Create account/) };
    expect(Object.values(refs).every(Boolean), text).toBe(true);
    return refs;
  };
  const fill = async (refs: { name: string; toggle: string; submit: string }, value: string) =>
    agent.act("fill", { fields: [{ ref: refs.name, value: "Ada" }, { ref: refs.toggle, value }], submit_ref: refs.submit });

  const cases = Object.entries(LAYOUTS).flatMap(([name, l]) => [false, true].flatMap((on) => [true, false].map((want) => ({ name, l, on, want }))));
  it.each(cases)("$name: on $on, wanted $want, and the form is sent", async ({ name, l, on, want }) => {
    const refs = await open(`layout=${encodeURIComponent(name)}&on=${on}`);
    const r = await fill(refs, String(want));
    expect(r.text).not.toMatch(/NOT FILLED/);
    expect(r.ok).toBe(true);
    // A radio stays on: "false" only says it is not the one wanted.
    expect(await page.main.evaluate(ON)).toBe(want || (!!l.radio && on));
    expect(await page.main.evaluate("document.body.dataset.sent")).toBe("1");
  }, 60_000);

  it("a toggle whose state the page does not show is said to be unreadable, never unchecked, and the form is not sent", async () => {
    const refs = await open("closed");
    const r = await fill(refs, "true");
    expect(r.text).toMatch(/NOT FILLED: e\d+: whether it is checked cannot be read \(it was clicked once\)/);
    expect(r.text).not.toMatch(/is unchecked/);
    expect(await page.main.evaluate("[document.body.dataset.clicks, document.body.dataset.sent || '0']")).toEqual(["1", "0"]);
  }, 60_000);

  it("a remember-this-device box ticked already is not unticked", async () => {
    for (const name of ["a checkbox in its label", "a checkbox beside its label", "a checkbox in a row with no label"]) {
      const refs = await open(`layout=${encodeURIComponent(name)}&on=true`);
      await (agent as unknown as { tick(ref: string): Promise<void> }).tick(refs.toggle);
      expect([name, await page.main.evaluate(ON)]).toEqual([name, true]);
    }
  }, 60_000);

  it("reads the input a label or a box in it belongs to, and never one of several", async () => {
    await page.navigate(`${origin}/?layout=${encodeURIComponent("a checkbox in its label")}`);
    const read = async (html: string, selector: string) => {
      await page.main.evaluate(`document.body.innerHTML = ${JSON.stringify(html)}; document.querySelectorAll('x-c').forEach((x) => (x.attachShadow({ mode: 'open' }).innerHTML = '<input type="checkbox" checked>')); 0`);
      return page.main.evaluate<ToggleState>(`(${TOGGLE_STATE}).call(document.querySelector(${JSON.stringify(selector)}))`);
    };
    const on = { on: true, radio: false }, unknown = { on: null, radio: false };
    expect(await read(`<label id="r"><x-c></x-c> News</label>`, "#r")).toEqual(on);
    expect(await read(`<label><input type="checkbox" checked><i id="r"></i></label>`, "#r")).toEqual(on);
    expect(await read(`<label for="z"><i id="r"></i></label><input id="z" type="radio" checked>`, "#r")).toEqual({ on: true, radio: true });
    // One box among several says nothing of which toggle is its own.
    expect(await read(`<label><input type="checkbox" checked><input type="checkbox"><i id="r"></i></label>`, "#r")).toEqual(unknown);
    expect(await read(`<div id="r"><input type="checkbox" checked><input type="checkbox"></div>`, "#r")).toEqual(unknown);
    // What the element says of itself goes before an input inside or around it, in both directions.
    expect(await read(`<div id="r" role="switch" aria-checked="true"><input type="checkbox" hidden>News</div>`, "#r")).toEqual(on);
    expect(await read(`<div id="r" role="switch" aria-checked="false"><input type="checkbox" hidden checked>News</div>`, "#r")).toEqual({ on: false, radio: false });
    expect(await read(`<div id="r" role="radio" aria-checked="true"><input type="checkbox" hidden>News</div>`, "#r")).toEqual({ on: true, radio: true });
    expect(await read(`<div id="r" role="checkbox" aria-checked="mixed">News</div>`, "#r")).toEqual(unknown);
    expect(await read(`<label><input type="checkbox" checked><i id="r" role="switch" aria-checked="false"></i></label>`, "#r")).toEqual({ on: false, radio: false });
    expect(await read(`<div id="r" role="checkbox">News</div>`, "#r")).toEqual(unknown);
  }, 60_000);
});
