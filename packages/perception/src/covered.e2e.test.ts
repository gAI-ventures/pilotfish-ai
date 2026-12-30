// Elements under a layer drawn over the page (from the capture's paint order), and toggles drawn over hidden native
// inputs, on real Chromium (29 Nov, rebuild row 9).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { launch, type Browser } from "@pilotfish/browser";
import { captureSnapshot, serializeSnapshot } from "./index.js";

const E2E = process.env.PILOTFISH_E2E === "1";
const page = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>T</title></head><body style="margin:0;font-family:sans-serif">${body}</body></html>`;

const PROMO = page(`<main style="padding:24px"><h1>Mug</h1><button id="add">Add to cart</button> <a href="/more">More mugs</a></main>
<div style="position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:9"><div style="background:#fff;width:320px;margin:120px auto;padding:20px;position:relative">
<span style="position:absolute;right:10px;top:6px;cursor:pointer">✕</span><h2>Get 20% off your first order!</h2><input placeholder="Your email"><button>Join</button></div></div>`);

// A fixed header over content scrolled under it, and a small toast: no layer over the page.
const HEADER = page(`<header style="position:fixed;top:0;left:0;right:0;height:60px;background:#fff;z-index:5"><a href="/">Shop</a></header>
<main style="padding-top:20px"><button style="margin-top:30px">Under the header</button><p style="height:2000px">Long page</p></main>
<div style="position:fixed;bottom:10px;right:10px;width:200px;height:50px;background:#333;color:#fff">Saved</div>`);

// A dialog of the page's own (role dialog), over part of a form.
const DIALOG = page(`<form style="padding:20px"><p style="margin:0"><label>Name <input></label></p><p style="margin:200px 0 0"><button type="button">Save</button></p></form>
<div role="dialog" aria-label="Choose a date" style="position:absolute;left:0;top:150px;width:500px;height:200px;background:#fff;border:1px solid;z-index:3"><button>1</button><button>2</button></div>`);

// Segmented controls: hidden radios beside their labels (no box holds one alone), and radios display:none inside labels.
const TOGGLES = page(`<div role="group" aria-label="Trip">
<input type="radio" class="btn-check" name="trip" id="rt" checked style="position:absolute;clip:rect(0,0,0,0);width:1px;height:1px;overflow:hidden">
<label class="btn" for="rt" style="display:inline-block;padding:8px;border:1px solid">Round trip</label>
<input type="radio" class="btn-check" name="trip" id="ow" style="position:absolute;clip:rect(0,0,0,0);width:1px;height:1px;overflow:hidden">
<label class="btn" for="ow" style="display:inline-block;padding:8px;border:1px solid">One way</label></div>
<div><label style="display:inline-block;padding:8px;cursor:pointer"><input type="radio" name="cls" value="e" style="display:none"> Economy</label>
<label style="display:inline-block;padding:8px;cursor:pointer"><input type="radio" name="cls" value="b" checked style="display:none"> Business</label></div>`);

// One toggle on a page short enough for its form, or the whole body, to pass for the toggle's row (30 Dec). The three
// ways pages hide the input they draw over.
const HIDDEN = {
  "display:none": "display:none",
  "no size": "position:absolute;opacity:0;width:0;height:0",
  "screen readers only": "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);border:0",
};
const toggle = (type: string, style = HIDDEN["no size"]) => `<input type="${type}" id="t" style="${style}">`;
const BOX = `<span style="display:inline-block;width:16px;height:16px;border:1px solid"></span>`;
const ROW = "display:flex;justify-content:space-between;align-items:center;padding:8px";
/** The row ticks its own input, as a page whose rows are no <label> does; a press on a link or button inside is not one. */
const ROW_JS = `<script>document.querySelector("#row").addEventListener("click", (e) => { if (!e.target.closest("a, button")) document.querySelector("#t").checked = true; });</script>`;
const SHORT: Record<string, { html: string; name: string; tag: string }> = {
  // The label around the input is its row, never the box around the label.
  ...Object.fromEntries(Object.entries(HIDDEN).flatMap(([how, style]) => ["checkbox", "radio"].flatMap((type) => {
    const label = `<label>${toggle(type, style)}${BOX} I agree to the terms</label>`;
    return [
      [`${type}, ${how}, in a form`, { html: `<h1>Join</h1><p>Two steps.</p><form><input aria-label="Name">${label}<button type="button">Send</button></form>`, name: "I agree to the terms", tag: "label" }],
      [`${type}, ${how}, on a page of its own`, { html: `<h1>Join</h1>${label}<button>Send</button>`, name: "I agree to the terms", tag: "label" }],
    ];
  }))),
  "a label whose middle is a link": { html: `<form><label>${toggle("checkbox")}${BOX} I agree to the <a href="#terms">terms of service and the privacy policy</a> today</label><button type="button">Send</button></form>`, name: "I agree to the terms of service and the privacy policy today", tag: "span" },
  "a label with no box of its own": { html: `<form><input aria-label="Name"><label style="display:contents">${toggle("checkbox")}${BOX}<span>I agree</span></label><button type="button">Send</button></form>`, name: "I agree", tag: "span" },
  "a switch whose label is only the drawn box": { html: `<h2>Settings</h2><div style="${ROW}"><span>Dark mode</span><label>${toggle("checkbox")}${BOX}</label></div>`, name: "Dark mode", tag: "label" },
  "a switch in a part of the page hidden from assistive tech": { html: `<div aria-hidden="true"><div style="${ROW}"><span>Dark mode</span><label>${toggle("checkbox")}${BOX}</label></div></div>`, name: "Dark mode", tag: "label" },
  "a label with the price outside it": { html: `<div style="${ROW}"><label>${toggle("checkbox")}${BOX} Cheese</label><span>+ 40</span></div>`, name: "Cheese", tag: "label" },
  // No label: the option's whole row, name and price included, and nothing around it.
  "a row with its price, under a heading": { html: `<h1>Extras</h1><div id="row" style="${ROW}"><div>${toggle("checkbox")}${BOX} Green salad</div><span>+ 105</span></div>${ROW_JS}`, name: "Green salad + 105", tag: "div" },
  "a row beside a field and a button": { html: `<form><input aria-label="Email"><div id="row">${toggle("checkbox")}${BOX} Remember me</div><button type="button">Send</button></form>${ROW_JS}`, name: "Remember me", tag: "div" },
  "a row with a stepper": { html: `<ul><li id="row" style="${ROW}"><div>${toggle("checkbox")}${BOX} Fries</div><div><button>-</button> 1 <button>+</button></div></li></ul>${ROW_JS}`, name: "Fries", tag: "div" },
  "a drawn box in a row with a link": { html: `<form><div id="row"><div style="display:inline-block">${toggle("checkbox")}${BOX}</div> I agree to the <a href="#terms">terms</a></div><button type="button">Send</button></form>${ROW_JS}`, name: "I agree to the terms", tag: "div" },
  "a card that is one target, its details below": { html: `<h1>Gift</h1><div id="row" style="border:1px solid;padding:8px;cursor:pointer"><div>${toggle("checkbox")}${BOX} Gift wrap</div><div>Paper and a note</div></div>${ROW_JS}`, name: "Gift wrap Paper and a note", tag: "div" },
};

describe.skipIf(!E2E)("layers over the page and hidden toggles (perception e2e)", () => {
  let browser: Browser;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      const short = SHORT[decodeURIComponent(req.url!.slice(1))];
      if (short) return void res.end(page(short.html));
      if (req.url === "/own-toggle") return void res.end(page(`<form><div><button type="button" role="checkbox" aria-checked="false" aria-label="Accept terms" style="width:16px;height:16px"></button>${toggle("checkbox", HIDDEN["display:none"])} Accept terms</div></form>`));
      if (req.url === "/other-label") return void res.end(page(`<form><label for="z">${toggle("checkbox")}${BOX} Extra</label><input id="z"></form>`));
      res.end(req.url === "/promo" ? PROMO : req.url === "/header" ? HEADER : req.url === "/dialog" ? DIALOG : req.url === "/toggles" ? TOGGLES : page("<h1>Home</h1>"));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await launch({ headless: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it("marks what a promo layer is drawn over, names the layer, and leaves its own controls unmarked", async () => {
    const p = await browser.newPage();
    await p.navigate(origin + "/promo");
    const snap = await captureSnapshot(p, { viewportBand: 1 });
    const text = serializeSnapshot(snap);
    expect(text).toMatch(/^\(covered by the layer "Get 20% off your first order!" drawn over the page/m);
    expect(text).toMatch(/\|COVERED\|\[e\d+\]<button[^\n]*>Add to cart/);
    expect(text).toMatch(/\|COVERED\|\[e\d+\]<a[^\n]*>More mugs/);
    expect(text).toMatch(/^\s*\[e\d+\]<button[^\n]*>Join/m);
    expect(text).toMatch(/^\s*\[e\d+\]<input[^\n]*Your email/m);
    await p.close();
  }, 60_000);

  it("marks nothing under a fixed header or a toast, and only what a dialog is drawn over", async () => {
    const p = await browser.newPage();
    await p.navigate(origin + "/header");
    await p.main.evaluate("window.scrollTo(0, 40)");
    const text = serializeSnapshot(await captureSnapshot(p, { viewportBand: 1 }));
    expect(text).not.toMatch(/COVERED|covered by/);
    await p.navigate(origin + "/dialog");
    const d = serializeSnapshot(await captureSnapshot(p, { viewportBand: 1 }));
    expect(d).toMatch(/covered by the dialog "Choose a date"/);
    expect(d).toMatch(/\|COVERED\|\[e\d+\]<button[^\n]*>Save/);
    expect(d).not.toMatch(/\|COVERED\|\[e\d+\]<input/);
    await p.close();
  }, 60_000);

  it("a hidden radio is its label's control with its state: beside the label (for=) or not drawn inside it", async () => {
    const p = await browser.newPage();
    await p.navigate(origin + "/toggles");
    const snap = await captureSnapshot(p, { viewportBand: 1 });
    const radio = (name: string) => [...snap.byRef.values()].find((n) => n.role === "radio" && n.name.includes(name));
    expect(radio("Round trip")?.checked).toBe(true);
    expect(radio("One way")?.checked ?? false).toBe(false);
    expect(radio("Business")?.checked).toBe(true);
    expect(radio("Economy")?.checked ?? false).toBe(false);
    // The 1 px inputs are not targets of their own beside their labels.
    expect([...snap.byRef.values()].filter((n) => n.tag === "input" && n.attrs["name"] === "trip")).toHaveLength(0);
    await p.close();
  }, 60_000);

  it.each(Object.entries(SHORT))("a hidden toggle on a short page has a ref that ticks it: %s", async (name, want) => {
    const p = await browser.newPage();
    await p.navigate(`${origin}/${encodeURIComponent(name)}`);
    const snap = await captureSnapshot(p, { viewportBand: 1 });
    const toggles = [...snap.byRef.values()].filter((n) => n.role === "checkbox" || n.role === "radio");
    expect(toggles.map((n) => [n.tag, n.name])).toEqual([[want.tag, want.name]]);
    await p.click(toggles[0]!.frame, toggles[0]!.backendNodeId);
    expect(await p.main.evaluate("document.querySelector('#t').checked + location.hash")).toBe("true");
    const after = [...(await captureSnapshot(p, { viewportBand: 1, previous: snap })).byRef.values()].find((n) => n.name === want.name && n.tag === want.tag);
    expect(after?.checked).toBe(true);
    await p.close();
  }, 60_000);

  it("a hidden input beside the toggle the page draws itself, or inside another field's label, makes nothing else a checkbox", async () => {
    const p = await browser.newPage();
    for (const [name, tags] of [["own-toggle", ["button"]], ["other-label", []]] as const) {
      await p.navigate(`${origin}/${name}`);
      const snap = await captureSnapshot(p, { viewportBand: 1 });
      expect([...snap.byRef.values()].filter((n) => n.role === "checkbox").map((n) => n.tag)).toEqual(tags);
    }
    await p.close();
  }, 60_000);
});
