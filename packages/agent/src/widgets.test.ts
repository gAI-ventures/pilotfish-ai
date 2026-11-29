import { describe, expect, it } from "vitest";
import type { SnapNode, Snapshot } from "@pilotfish/perception";
import { placeWords, preselectedFor, renderRows } from "./agent.js";

/** A minimal element tree for the functions that read a snapshot's nodes. */
function el(tag: string, extra: Partial<SnapNode> = {}, children: Array<SnapNode | string> = []): SnapNode {
  const n = { tag, nodeType: 1, attrs: {}, role: "", name: "", visible: true, interactive: false, scrollable: false, isIframe: false, nth: 0, identity: "", groupSize: 1, depth: 0, backendNodeId: Math.floor(Math.random() * 1e9), frameId: "f", parent: null, children: [], ...extra } as unknown as SnapNode;
  for (const c of children) {
    const child = typeof c === "string" ? ({ tag: "#text", nodeType: 3, text: c, attrs: {}, role: "", name: "", visible: true, children: [], parent: null } as unknown as SnapNode) : c;
    child.parent = n;
    n.children.push(child);
  }
  return n;
}
function snapOf(root: SnapNode): Snapshot {
  const nodes: SnapNode[] = [];
  const walk = (n: SnapNode) => {
    nodes.push(n);
    n.children.forEach(walk);
  };
  walk(root);
  return { nodes, root, byRef: new Map() } as unknown as Snapshot;
}

describe("a choice the page already made stands (preselectedFor)", () => {
  const checkout = snapOf(
    el("main", {}, [
      el("section", {}, [
        el("h2", { role: "heading" }, ["Delivery address"]),
        el("div", { role: "radiogroup" }, [el("div", { role: "radio", checked: true, name: "Home, 12 Park Street" }, ["Home, 12 Park Street"]), el("div", { role: "radio", checked: false, name: "Office, 4 Mill Road" }, ["Office, 4 Mill Road"])]),
      ]),
      el("section", {}, [el("h2", { role: "heading" }, ["Payment"]), el("div", { role: "radio", checked: true, name: "Saved card ending 4242" }, ["Saved card ending 4242"])]),
    ]),
  );

  it("names the saved address already selected for a question about the address", () => {
    expect(preselectedFor("Which delivery address should I use?", [], checkout)).toBe("Home, 12 Park Street");
    expect(preselectedFor("Before I continue:", [{ question: "Address?", options: ["Home, 12 Park Street", "Office, 4 Mill Road"] }], checkout)).toBe("Home, 12 Park Street");
  });

  it("never answers how to pay, nor a question about something the page has not chosen", () => {
    expect(preselectedFor("Which payment method should I use?", [], checkout)).toBe("");
    expect(preselectedFor("Which size do you want?", [], checkout)).toBe("");
    expect(preselectedFor("Here is what I found.", [], checkout)).toBe("");
  });

  it("reads a native list set past its placeholder, never its placeholder", () => {
    const picked = snapOf(el("form", {}, [el("label", {}, ["Delivery slot"]), el("select", { options: [{ value: "", label: "Choose a slot", selected: false }, { value: "am", label: "Morning 8-11", selected: true }] })]));
    const none = snapOf(el("form", {}, [el("label", {}, ["Delivery slot"]), el("select", { options: [{ value: "", label: "Choose a slot", selected: true }, { value: "am", label: "Morning 8-11", selected: false }] })]));
    expect(preselectedFor("Which delivery slot should I pick?", [], picked)).toBe("Morning 8-11");
    expect(preselectedFor("Which delivery slot should I pick?", [], none)).toBe("");
  });
});

describe("rows collected as objects, written in code (renderRows)", () => {
  const rows = [
    { title: "First | post", score: 745, url: "/a" },
    { title: "Second", score: 48 },
  ];
  it("writes a Markdown table by default, every key a column", () => {
    expect(renderRows(rows)).toBe("| title | score | url |\n| --- | --- | --- |\n| First \\| post | 745 | /a |\n| Second | 48 |  |");
  });
  it("writes csv, json or lines when asked", () => {
    expect(renderRows(rows, "csv")).toBe('title,score,url\nFirst | post,745,/a\nSecond,48,');
    expect(JSON.parse(renderRows(rows, "json"))).toEqual(rows);
    expect(renderRows(rows, "lines")).toBe("First | post | 745 | /a\nSecond | 48 | ");
  });
});

describe("words that tell places apart (placeWords)", () => {
  it("keeps names and leaves out the words every address has", () => {
    expect(placeWords("Acme Hub Spire, Tech City, Springfield")).toEqual(["acme", "spire", "tech", "springfield"]);
    expect(placeWords("12 Main Road, near the station")).toEqual(["station"]);
  });
});
