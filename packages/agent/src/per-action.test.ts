// The per-action decisions behind rebuild row 14 (29 Nov): what a page says about its site's bot defence (for the host's
// per-site input choice), and which probes an action's capture lets the harness skip.
import { describe, expect, it } from "vitest";
import type { Snapshot } from "@pilotfish/perception";
import { botSeen, LOOP_VIEW, mayShowEmpty, mayShowLoading } from "./agent.js";

const el = (role: string, attrs: Record<string, string> = {}) => ({ nodeType: 1, tag: "div", role, attrs, text: undefined });
const txt = (text: string) => ({ nodeType: 3, tag: "#text", role: "", attrs: {}, text });
const snap = (...nodes: Array<ReturnType<typeof el> | ReturnType<typeof txt>>) => ({ nodes }) as unknown as Pick<Snapshot, "nodes">;

describe("botSeen", () => {
  it("a check or a block page is a challenge; a site that does not serve the country is not a bot defence", () => {
    expect(botSeen({ category: "captcha", vendor: "human", signals: [] })).toBe("challenge");
    expect(botSeen({ category: "bot_challenge", vendor: "cloudflare", signals: [] })).toBe("challenge");
    expect(botSeen({ category: "hard_block", vendor: "akamai", signals: [] })).toBe("challenge");
    expect(botSeen({ category: "hard_block", vendor: "geo", signals: [] })).toBeNull();
  });

  it("a bot manager's own cookies or headers on a clear page are its presence", () => {
    expect(botSeen({ category: "none", signals: ["present:human cookie _px3"] })).toBe("vendor");
    expect(botSeen({ category: "none", signals: ["present:akamai cookie _abck"] })).toBe("vendor");
    expect(botSeen({ category: "none", signals: ["present:datadome header x-datadome"] })).toBe("vendor");
    expect(botSeen({ category: "none", signals: ["present:cloudflare cookie cf_clearance"] })).toBe("vendor");
  });

  it("Cloudflare's everyday cookie and a hidden captcha badge are no bot manager scoring the visit", () => {
    expect(botSeen({ category: "none", signals: ["present:cloudflare cookie __cf_bm"] })).toBeNull();
    expect(botSeen({ category: "none", signals: ["present:recaptcha invisible/v3 (badge only)"] })).toBeNull();
    expect(botSeen({ category: "none", signals: [] })).toBeNull();
  });
});

describe("mayShowLoading", () => {
  it("a progress bar, aria-busy or the site's own wait line may be an indicator: the probe runs", () => {
    expect(mayShowLoading(snap(el("progressbar")))).toBe(true);
    expect(mayShowLoading(snap(el("generic", { "aria-busy": "true" })))).toBe(true);
    expect(mayShowLoading(snap(el("generic", { role: "progressbar" })))).toBe(true);
    expect(mayShowLoading(snap(txt("Loading results…")))).toBe(true);
    expect(mayShowLoading(snap(txt("Please wait while we search")))).toBe(true);
    expect(mayShowLoading(snap(txt("Redirecting in 5 seconds")))).toBe(true);
  });

  it("a page with none of them skips the probe", () => {
    expect(mayShowLoading(snap(el("heading"), txt("Desk lamps"), txt("Loading docks and bays"), el("generic", { "aria-busy": "false" })))).toBe(false);
  });
});

describe("mayShowEmpty", () => {
  it("a no-results line may be one: the probe runs; a page with none skips it", () => {
    expect(mayShowEmpty(snap(txt("No results found for “lamp”")))).toBe(true);
    expect(mayShowEmpty(snap(txt("0 properties")))).toBe(true);
    expect(mayShowEmpty(snap(txt("Desk lamps"), txt("12 results")))).toBe(false);
  });
});

describe("LOOP_VIEW", () => {
  it("is a non-empty marker (the loop reads only that a step changed the page)", () => {
    expect(LOOP_VIEW.length).toBeGreaterThan(0);
  });
});
