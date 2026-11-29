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

describe.skipIf(!E2E)("layers over the page and hidden toggles (perception e2e)", () => {
  let browser: Browser;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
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
});
