import { afterEach, describe, expect, it, vi } from "vitest";
import { Page } from "./page.js";

// Exercise the actual adaptive settle implementation with a controlled clock, not a copy of its loop.
const settleFast = (Page.prototype as unknown as { settleFast: (opts: { since: number }, start: number) => Promise<unknown> }).settleFast;
afterEach(() => vi.useRealTimers());

describe("adaptive settle completion", () => {
  it("does not round a completed onset probe up to the next 15 ms poll", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const evaluate = vi.fn(async (script: string) => {
      expect(script).toContain("10"); // 140 ms of the 150 ms onset window has already elapsed.
      return new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10));
    });
    const frame = { network: { requestsSince: () => 0 }, evaluate };
    const page = { url: "https://fixture.test/", main: frame, frames: () => [frame], lastNavigationAt: 0 };
    let finished = false;
    const pending = settleFast.call(page, { since: 860 }, 1000).then((result) => { finished = true; return result; });
    await vi.advanceTimersByTimeAsync(10);
    expect(finished).toBe(true);
    await expect(pending).resolves.toMatchObject({ networkIdle: true, mutationsQuiet: true, elapsedMs: 10 });
  });

  /** A page that started loading another document at `startedAt` (Page.frameStartedNavigating) and has not committed it. */
  function loadingPage(startedAt: number) {
    const frame = { network: { requestsSince: () => 0, pendingSince: () => 0 }, evaluate: vi.fn(async () => true), frameId: "MAIN" };
    const waitForContent = vi.fn(async () => true);
    const page = {
      url: "https://fixture.test/",
      main: frame,
      frames: () => [frame],
      lastNavigationAt: 0,
      navigationPending: true,
      navigationStartedAt: startedAt,
      pendingNavigationUrl: "https://other.test/slow",
      closedReason: null,
      crashedReason: null,
      writesSince: () => [],
      waitForContent,
    };
    return { page, waitForContent };
  }

  it("a load the action started is waited for until it commits, then its content (row 7)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const { page, waitForContent } = loadingPage(1005);
    let result: { navigation?: unknown } | undefined;
    const pending = settleFast.call(page, { since: 1000 }, 1000).then((r) => (result = r as { navigation?: unknown }));
    // Before: nothing was in flight that counted (the document of another site was noise) and nothing had committed:
    // the settle ended after the onset window, with the page about to change.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(result).toBeUndefined();
    // The server answers at 2.5 s: the commit ends the wait, and the content wait follows.
    page.navigationPending = false;
    page.lastNavigationAt = Date.now();
    await vi.advanceTimersByTimeAsync(100);
    await pending;
    expect(waitForContent).toHaveBeenCalled();
    expect(result?.navigation).toBeUndefined();
  });

  it("a load that never commits is reported as still on its way after the cap, never as nothing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const { page, waitForContent } = loadingPage(1005);
    let result: { navigation?: { url: string; pendingMs: number } } | undefined;
    const pending = settleFast.call(page, { since: 1000 }, 1000).then((r) => (result = r as typeof result));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3_000);
    await pending;
    expect(waitForContent).not.toHaveBeenCalled();
    expect(result?.navigation?.url).toBe("https://other.test/slow");
    // Counted from the load's start (5 ms after the action began).
    expect(result?.navigation?.pendingMs).toBe(9_995);
  });

  it("a write the server answered is not waited for to its end (a body the page never reads)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const frame = { network: { requestsSince: () => 1, pendingSince: () => 0 }, evaluate: vi.fn(async () => true), frameId: "MAIN" };
    // Answered (status 200) 10 ms after the click, and never finished: Chrome holds the unread body.
    const page = { url: "https://fixture.test/", main: frame, frames: () => [frame], lastNavigationAt: 0, navigationPending: false, navigationStartedAt: 0, writesSince: () => [{ method: "POST", url: "https://fixture.test/api/add", startedAt: 1001, status: 200 }], waitForContent: vi.fn(async () => true) };
    let finished = false;
    const pending = settleFast.call(page, { since: 1000 }, 1000).then(() => (finished = true));
    // Before: the 6 s write deadline ran out on every such click.
    await vi.advanceTimersByTimeAsync(100);
    expect(finished).toBe(true);
    await pending;
  });

  it("a load that started before the action is not the action's", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const { page } = loadingPage(900);
    (page.main.evaluate as ReturnType<typeof vi.fn>).mockImplementation(async () => new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 150)));
    let finished = false;
    const pending = settleFast.call(page, { since: 1000 }, 1000).then(() => (finished = true));
    await vi.advanceTimersByTimeAsync(160);
    expect(finished).toBe(true);
    await pending;
  });

  it("still waits for the full onset window when nothing starts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const evaluate = vi.fn(async (script: string) => {
      expect(script).toContain("150");
      return new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 150));
    });
    const frame = { network: { requestsSince: () => 0 }, evaluate };
    const page = { url: "https://fixture.test/", main: frame, frames: () => [frame], lastNavigationAt: 0 };
    let finished = false;
    const pending = settleFast.call(page, { since: 1000 }, 1000).then((result) => { finished = true; return result; });
    await vi.advanceTimersByTimeAsync(149);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toBe(true);
    await expect(pending).resolves.toMatchObject({ elapsedMs: 150 });
  });
});
