import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "@pilotfish/browser";
import { FRONT_MS, TabManager } from "./tabs.js";

/** A browser stand-in: pages, the page/pageClosed events, and which page was last brought to the front. */
function fakeBrowser() {
  const hooks: Record<string, Array<(p: unknown) => void>> = { page: [], pageClosed: [] };
  const pages: Array<Record<string, unknown>> = [];
  let front: unknown = null;
  const browser = {
    allPages: () => pages,
    on: (e: string, f: (p: unknown) => void) => (hooks[e]!.push(f), () => undefined),
    root: { on: () => () => undefined },
  };
  const make = (id: string, openerId?: string) => {
    const p: Record<string, unknown> = { targetId: id, openerId, url: `https://shop.test/${id}`, closed: false, browser, targetInfo: { browserContextId: "ctx" } };
    p["bringToFront"] = async () => void (front = p);
    return p;
  };
  return {
    first: (() => {
      const p = make("a");
      pages.push(p);
      return p as unknown as Page;
    })(),
    open: (id: string, openerId?: string) => {
      const p = make(id, openerId);
      pages.push(p);
      front = p; // a new tab comes to the front in a headed browser
      for (const h of hooks["page"]!) h(p);
      return p as unknown as Page;
    },
    close: (p: Page) => {
      (p as unknown as Record<string, unknown>)["closed"] = true;
      pages.splice(pages.indexOf(p as unknown as Record<string, unknown>), 1);
      for (const h of hooks["pageClosed"]!) h(p);
    },
    front: () => front,
  };
}

describe("tab table: the current tab's changes and the front tab (29 Nov)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("tells its hooks when the agent switches tabs and when the current one closes", async () => {
    const b = fakeBrowser();
    const tabs = new TabManager(b.first);
    const seen: string[] = [];
    tabs.onChange((p) => seen.push((p as unknown as { targetId: string }).targetId));
    const popup = b.open("b", "a");
    await tabs.switchTo(popup);
    expect(seen).toEqual(["b"]);
    b.close(popup);
    expect(seen).toEqual(["b", "a"]);
    tabs.dispose();
  });

  it("a tab one of ours opened that the agent does not follow gives the front back to the agent's tab", async () => {
    const b = fakeBrowser();
    const tabs = new TabManager(b.first);
    b.open("b", "a");
    expect(b.front()).not.toBe(b.first);
    await vi.advanceTimersByTimeAsync(FRONT_MS + 10);
    expect(b.front()).toBe(b.first);
    tabs.dispose();
  });

  it("one the agent followed stays in front; a tab with no opener of ours is left alone", async () => {
    const b = fakeBrowser();
    const tabs = new TabManager(b.first);
    const popup = b.open("b", "a");
    await tabs.switchTo(popup);
    await vi.advanceTimersByTimeAsync(FRONT_MS + 10);
    expect(b.front()).toBe(popup);
    const helper = b.open("c");
    await vi.advanceTimersByTimeAsync(FRONT_MS + 10);
    expect(b.front()).toBe(helper);
    tabs.dispose();
  });
});

describe("a tab the harness opens for itself (10 Dec)", () => {
  it("is never the run's, even in an action's tab window; one opened by a page of ours still is", async () => {
    const b = fakeBrowser();
    const tabs = new TabManager(b.first);
    tabs.expectTabs(60_000);
    const own = await tabs.aside(async () => b.open("tool"));
    expect(tabs.pages().map((p) => p.targetId)).toEqual(["a"]);
    // Outside aside, the same unlinked tab in the window is the run's, as before.
    b.close(own);
    b.open("late");
    expect(tabs.pages().map((p) => p.targetId)).toEqual(["a", "late"]);
    // A popup a tab of ours opens during aside is still followed.
    await tabs.aside(async () => b.open("popup", "a"));
    expect(tabs.pages().map((p) => p.targetId)).toContain("popup");
    // A failing aside leaves the tracker as it was.
    await expect(tabs.aside(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    b.open("after");
    expect(tabs.pages().map((p) => p.targetId)).toContain("after");
    tabs.dispose();
  });
});
