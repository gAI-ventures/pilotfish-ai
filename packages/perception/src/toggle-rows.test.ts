// lendHiddenToggles on hand-built captures: its cost (30 Dec), counted in steps through the tree so that no clock
// decides, and what names a toggle whose label holds more than its own row.
import { describe, expect, it } from "vitest";
import { lendHiddenToggles, type SnapNode } from "./snapshot.js";

let backend = 1;
let steps = 0;
type Kid = SnapNode | string;
/** A node that counts every read of its children and of its parent. */
function node(extra: Partial<SnapNode>, kids: Kid[] = []): SnapNode {
  const n = { nodeType: 1, tag: "div", role: "", name: "", attrs: {}, visible: true, interactive: false, scrollable: false, isIframe: false, frameId: "F", backendNodeId: backend++, nth: 0, identity: "", groupSize: 1, ...extra } as SnapNode;
  let parent: SnapNode | null = null;
  const children = kids.map((k) => (typeof k === "string" ? node({ nodeType: 3, tag: "#text", text: k, rect: n.rect }) : k));
  Object.defineProperties(n, {
    children: { get: () => (steps++, children) },
    parent: { get: () => (steps++, parent), set: (p: SnapNode) => (parent = p) },
  });
  for (const c of children) c.parent = n;
  return n;
}
/** A box `y` pixels down the page. */
const el = (tag: string, y: number, kids: Kid[] = [], extra: Partial<SnapNode> = {}, height = 20) => node({ tag, rect: { x: 0, y, width: 200, height }, ...extra }, kids);
const hidden = (attrs: Record<string, string> = {}) => node({ tag: "input", attrs: { type: "checkbox", ...attrs }, visible: false });
const list = (n: number, make: (i: number) => SnapNode) => Array.from({ length: n }, (_, i) => make(i));
/** The page's nodes in document order, as a capture lists them. */
function page(kids: Kid[], height = 100_000): SnapNode[] {
  const out: SnapNode[] = [];
  const walk = (n: SnapNode) => { out.push(n); n.children.forEach(walk); };
  walk(el("body", 0, kids, {}, height));
  return out;
}

describe("the cost of giving hidden toggles their rows", () => {
  // Each page has `n` of everything it repeats; toggles have no words, so their names are looked for around them.
  const words = (n: number) => el("div", 0, list(4 * n, () => el("i", 0, ["word"])), {}, 5_000);
  const drawn = (y: number, attrs: Record<string, string> = {}) => el("label", y, [hidden(attrs), el("span", y)]);
  const PAGES: Record<string, (n: number) => Kid[]> = {
    "toggles after a page of words": (n) => [words(n), ...list(n, (i) => el("div", 6_000 + 30 * i, [drawn(6_000 + 30 * i)]))],
    "toggles with no label after a page of words": (n) => [words(n), ...list(n, (i) => el("div", 6_000 + 30 * i, [hidden(), el("span", 6_000 + 30 * i)]))],
    "one label around every toggle": (n) => [el("label", 0, list(n, (i) => el("div", 30 * i, [hidden(), el("span", 30 * i)])), {}, 30 * n)],
    "labels in one place, their inputs in another": (n) => [
      el("div", 0, list(n, (i) => hidden({ id: `t${i}` })), {}, 10),
      el("div", 0, [words(n), ...list(n, (i) => el("label", 6_000 + 30 * i, [], { attrs: { for: `t${i}` } }))], {}, 90_000),
    ],
    "many inputs under one id": (n) => [el("label", 0, list(n, () => el("i", 0)), { attrs: { for: "t" } }), ...list(n, () => hidden({ id: "t" }))],
    "one toggle's label full of links": (n) => [el("label", 0, [hidden(), el("span", 0), ...list(n, (i) => el("a", 0, [`link ${i}`], { role: "link", attrs: { href: "#" } }))])],
    "toggles in nested boxes, each beside its own words": (n) => [
      ...list(n / 10, (i) => { let box = drawn(300 * i); for (let k = 0; k < 40; k++) box = el("div", 300 * i, [box], {}, k < 20 ? 20 : 200); return box; }),
    ],
  };

  it.each(Object.entries(PAGES))("grows with the page, not with the page times its toggles: %s", (_name, make) => {
    const cost = (n: number) => {
      const nodes = page(make(n));
      steps = 0;
      expect(lendHiddenToggles(nodes)).toBe(true);
      return steps / nodes.length;
    };
    const small = cost(200), large = cost(1_600);
    // Steps for each node of the page: about the same on a page eight times the size.
    expect(large).toBeLessThan(small * 1.5);
  });
});

describe("the name of a toggle's row", () => {
  const lentIn = (kids: Kid[]) => {
    const nodes = page(kids);
    lendHiddenToggles(nodes);
    return nodes.filter((n) => n.interactive && n.role === "checkbox").map((n) => [n.tag, n.name]);
  };

  it("is the row's own words when one label is around several toggles", () => {
    const row = (y: number, name: string) => el("div", y, [hidden(), el("span", y), name]);
    expect(lentIn([el("label", 0, ["Pick any", row(30, "Cheese"), row(60, "Olives")], {}, 90)])).toEqual([["div", "Cheese"], ["div", "Olives"]]);
  });

  it("is the label's words when the label is too tall to be the row", () => {
    expect(lentIn([el("label", 0, [el("div", 0, [hidden(), el("span", 0)]), el("div", 150, ["Blue"])], {}, 200)])).toEqual([["div", "Blue"]]);
  });
});
